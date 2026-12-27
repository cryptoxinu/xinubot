import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskRecord, TasksQuery } from '@xinu/proto';
import { setLinkHooks } from '../../engine/registry.ts';
import { begunBy } from '../../engine/links.ts';
import type { Reader } from '../../engine/rows.ts';
import { WORD_WAITS, answerNow } from '../../engine/word-waits.ts';
import { onNoticeAction } from '../../gateway/mount.ts';
import { mountTasks } from '../../gateway/routes/tasks.ts';
import { XinuError } from '../../errors.ts';
import type { DaemonModule, Host } from '../../host.ts';
import { idMaker } from '../../ids.ts';
import { registerFacts, registerFloor, signature } from '../../policy/index.ts';
import { promptPart } from '../../prompt/parts.ts';
import { registerLinkedInput } from '../../runtime/linked-input.ts';
import { registerTurnHandler } from '../../runtime/turn-handlers.ts';
import type { DataDir } from '../../store/datadir.ts';
import type { Tx } from '../../store/index.ts';
import { consultBotTool } from '../../tools/consult-bot/index.ts';
import { spawnTaskTool } from '../../tools/spawn-task/index.ts';
import { taskTool } from '../../tools/task/index.ts';
import { Board } from './board.ts';
import { OwnerCancel } from './cancel.ts';
import { Consult } from './consult.ts';
import { type Asking, GUEST_MS, Guests } from './guests.ts';
import { Handoff } from './handoff.ts';
import { keepLoops, openLoops } from './loops.ts';
import { OwnTasks } from './own-tasks.ts';
import { partsOf } from './parts.ts';
import { Spawn } from './spawn.ts';
import { withSpent } from './spent.ts';
import { findTask, tasksWhere } from './tasks.ts';
import { TOLD_BOT, Told } from './told.ts';
import { Words } from './words.ts';

/** What bots can do for each other, for a part that is no tool. Each call belongs to a step of a run. */
export interface Delegation {
  consult: Pick<Consult, 'facts' | 'begin' | 'end' | 'answer'>;
  spawn: Pick<Spawn, 'facts' | 'begin' | 'check' | 'messageFacts' | 'message' | 'stop'>;
  handoff: Pick<Handoff, 'facts' | 'run'>;
  /**
   * For a message of the owner that is about to be stored: null, or what begins the run that answers it beside the one at
   * work. That gives the id of the run, and is called in the same transaction, once the message is there.
   */
  beside(r: Reader, m: Asking): ((t: Tx, messageId: string) => string) | null;
  /** Resolves when every run of that root has ended, within two seconds. */
  cancelTree(rootId: string, by: string): Promise<{ runs: number }>;
}
declare module '../../host.ts' {
  interface PortMap {
    delegation: Delegation;
  }
}

const NAME = 'delegation';

/** Bots ask each other, hand work on and split it (L14). No run that begins here has more than the one that began it. */
export function delegationModule(o: { dir: DataDir }): DaemonModule {
  let parts: ReturnType<typeof build> | null = null;
  const built = (): ReturnType<typeof build> => {
    if (parts === null) throw new Error('the module of delegation is not wired');
    return parts;
  };
  return {
    name: NAME,
    core: false,
    requires: [
      ...([
        'linkedRuns',
        'engine',
        'labels',
        'policy',
        'allowedChain',
        'pickModels',
        'toolRegistry',
      ] as const),
      ...(['roster', 'spaceContext', 'memoryService', 'retriever'] as const),
    ],
    wire(h) {
      parts = build(h, o.dir);
    },
    work: () => built().work(),
    stop: () => parts?.stop() ?? Promise.resolve(),
  };
}

function build(h: Host, dir: DataDir) {
  const p = partsOf(h, {
    newId: idMaker(h.clock),
    blob(sha256) {
      try {
        return readFileSync(join(dir.blobs, sha256));
      } catch (e) {
        // A purge takes the bytes, and with them what was read there.
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      }
    },
  });
  const board = new Board(p);
  const cancel = new OwnerCancel(p, board);
  const own = new OwnTasks(p, cancel, board);
  const told = new Told(p, cancel);
  const [consult, spawn, handoff] = [new Consult(p, told), new Spawn(p, told), new Handoff(p, told)];

  const guests = new Guests(p, () => h.ready(NAME));
  h.provide('delegation', {
    ...{ consult, spawn, handoff },
    beside: (r, m) => guests.beside(r, m),
    cancelTree: (rootId, by) => p.linked().cancelTree(rootId, by),
  });
  setLinkHooks(board);
  onNoticeAction(WORD_WAITS, (t, card) => {
    answerNow(t, card);
    return 'final';
  });
  onNoticeAction(TOLD_BOT, (t, card, action, c) => {
    if (action !== 'undo') throw new XinuError('unsupported', 'there is nothing to raise');
    told.undo(t, card, c.deviceId);
    return 'final';
  });
  registerLinkedInput(new Words(p, () => h.ready(NAME)));
  // Before all others: what is for another bot is not for the code of this talk either.
  registerTurnHandler('guests', 2, (m, ctx) => guests.first(m, ctx), { ms: GUEST_MS, files: true });
  // What it says of its labels counts beside those of the other parts.
  const loops = (runId: string) => p.store().readTx((r) => openLoops(r, runId));
  promptPart('volatile', ({ runId }) => Promise.try(() => loops(runId)), ['openLoops']);

  const isDone = (stepId: string): boolean => p.store().readTx((r) => begunBy(r, stepId)) !== null;
  const tools = [
    taskTool({ own: () => own, handoff: () => handoff, isDone }),
    consultBotTool(() => consult),
    spawnTaskTool(() => spawn),
  ];
  h.extend('toolRegistry', (r) => {
    for (const tool of tools) r.register(tool);
  });
  for (const { name } of tools) registerFacts(name, '*', []);
  // The owner's own words go anywhere they send them. Whatever a bot adds is shown to them first (SEC-029).
  registerFloor('task', 'handoff', null, (a) =>
    a.target['crosses'] === true ? [signature('crossing')] : [],
  );
  // What only some bots were told is the owner's to pass on (R-543).
  for (const [tool, operation] of [
    ['consult_bot', 'consult'],
    ['spawn_task', 'spawn'],
    ['spawn_task', 'message'],
    ['task', 'handoff'],
  ] as const)
    registerFloor(tool, operation, null, (a) => (a.target['tells'] === true ? [signature('sensitive')] : []));

  h.extend('memoryService', (memory) => {
    memory.onLoops((of, loops) => Promise.try(() => keepLoops(p, of, loops)));
  });
  mountTasks({
    older,
    find(t, id) {
      const task = findTask(t, id);
      return task === null ? null : withSpent(t, task);
    },
    cancel: (t, id, by) => void cancel.in(t, id, by),
    ended: (id, by) => {
      cancel.after(id, by);
    },
  });

  let unfollow: (() => void) | null = null;
  return {
    work(): Promise<void> {
      unfollow ??= both(
        board.follow(h.store),
        h.store.onCommit((events) => {
          told.saw(events);
        }),
        h.store.onCommit((events) => {
          p.keptBack.saw(events);
        }),
      );
      p.keptBack.look();
      told.look();
      board.look();
      board.wakeOpen();
      return Promise.resolve();
    },
    async stop(): Promise<void> {
      unfollow?.();
      unfollow = null;
      board.close();
      await told.close();
      p.telling.close();
    },
  };
}

const both =
  (...all: (() => void)[]) =>
  (): void => {
    for (const one of all) one();
  };

const AT_ONCE = 50;
/** One after the other, so that a page reads no more than it shows. */
function* older(t: Tx, q: TasksQuery, after: TaskRecord | null): Generator<TaskRecord> {
  let last: Pick<TaskRecord, 'createdAt' | 'id'> | null = after;
  for (;;) {
    const next = tasksWhere(
      t,
      `(?1 IS NULL OR space = ?1) AND (?2 IS NULL OR state = ?2)
         AND (?3 IS NULL OR from_bot = ?3 OR to_bot = ?3)
         AND (?4 IS NULL OR created_at < ?4 OR (created_at = ?4 AND id < ?5))
       ORDER BY created_at DESC, id DESC LIMIT ${AT_ONCE}`,
      [q.space ?? null, q.state ?? null, q.bot ?? null, last?.createdAt ?? null, last?.id ?? null],
    );
    for (const task of next) yield withSpent(t, task);
    if (next.length < AT_ONCE) return;
    last = next.at(-1) ?? null;
  }
}
