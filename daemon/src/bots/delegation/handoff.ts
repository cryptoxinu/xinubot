import type { JsonObject, Labels, MessageBlock } from '@xinu/proto';
import { intentOrNone } from '../../engine/intent.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { messageParts } from '../../runtime/input.ts';
import { labelsOfParts } from '../../runtime/history.ts';
import { unionLabels } from '../../store/tx.ts';
import { facts } from '../../tools/files/parts.ts';
import { NONE } from '../../tools/labels.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../../tools/types.ts';
import { cycle, modeBelow, requireBot, requireTaskRoom, requireTop } from './limits.ts';
import { callerOf, labelsOfCaller, nameOfBot, openThread, originOf, requireModel, say } from './links.ts';
import type { DelegationParts } from './parts.ts';
import { type Task, findTask, isHandedOn, writeTask } from './tasks.ts';

export interface HandoffArgs {
  bot: string;
  title?: string;
  body?: string;
  taskId?: string;
  forwardMessageId?: string;
  space?: string;
  budgetMicro?: number;
}
const FORWARDED = 'Forwarded message';
const NAMED = 60;

interface Forwarded {
  id: string;
  text: string;
  /** Typed or spoken by the owner on a device of theirs, and nothing of anybody else in it (rule 15). */
  isPure: boolean;
  labels: Labels;
}
/** What would go over, worked out from the rows and not from what a model says of it. */
interface Parcel {
  space: string;
  title: string;
  text: string;
  forwarded: Forwarded | null;
  existing: Task | null;
  labels: Labels;
  origin: Task['origin'];
  /** Something other than the owner's own words goes from one space to another. */
  crosses: boolean;
}

/** Work goes on with another bot, in a run and a thread of its own (rules 7, 13, 15, 27, 42). */
export class Handoff {
  readonly #p: DelegationParts;

  constructor(p: DelegationParts) {
    this.#p = p;
  }

  /** What the owner is asked about when it crosses: both spaces by name, and the whole text (SEC-029). */
  async facts(a: HandoffArgs, ctx: ToolContext): Promise<ActionFacts> {
    const { parcel, run } = this.#read((r) => ({ parcel: this.#pack(r, a, ctx), run: callerOf(r, ctx) }));
    // Before the owner is asked about something that could not be done.
    await requireModel(this.#p, { role: 'talk', bot: a.bot, space: parcel.space, labels: parcel.labels });
    return {
      ...{ subject: null, risks: [], account: null, machine: 'host' },
      target: targetOf(a.bot, run.space, parcel),
      payload: payloadOf(parcel),
    };
  }
  #read<T>(fn: (r: Reader) => T): T {
    return this.#p.store().readTx(fn);
  }

  async run(a: HandoffArgs, ctx: ToolContext): Promise<ToolResult> {
    const p = this.#p;
    const { space, labels } = this.#read((r) => this.#pack(r, a, ctx));
    await requireModel(p, { role: 'talk', bot: a.bot, space, labels });
    return ctx.commit((t) => {
      const run = callerOf(t, ctx);
      requireTop(run);
      const parcel = this.#pack(t, a, ctx);
      if (parcel.crosses) requireSame(parcel, ctx);
      requireTaskRoom(t, run);
      const { forwarded, existing, title, text } = parcel;
      const mode = modeBelow(t, run.mode, a.bot);
      const threadId = openThread(p, t, {
        ...{ bot: a.bot, space: parcel.space, title, caller: run, labels: parcel.labels },
      });
      const requestRef = intentOrNone(t, run) ?? existing?.body.requestRef;
      const task: Task = {
        ...{ id: existing?.id ?? p.newId('tsk'), space: parcel.space, title, state: 'open', mode },
        ...{ origin: parcel.origin, labels: parcel.labels, rootRunId: run.rootId },
        ...{ fromBot: run.bot, toBot: a.bot, threadId, createdAt: existing?.createdAt ?? p.clock.now() },
        body: {
          ...{ v: 1, text, attempts: 0, notes: existing?.body.notes ?? [] },
          ...(a.budgetMicro === undefined ? {} : { budgetMicro: a.budgetMicro }),
          ...(forwarded === null ? {} : { forwardedMessageId: forwarded.id }),
          ...(requestRef === undefined ? {} : { requestRef }),
        },
      };
      writeTask(t, task);
      const runId = p.linked().begin(t, {
        ...{ link: 'handoff', from: run.id, stepId: ctx.stepId, threadId, bot: a.bot, space: parcel.space },
        // Nobody watches it, whoever watched the one that gave it away.
        ...{ mode, attended: false, budgetMicro: a.budgetMicro ?? 0 },
        ...(requestRef === undefined ? {} : { requestRef }),
      });
      const origin = originOf(parcel.labels);
      say(p, t, { threadId, runId, text: wordsOf(parcel), origin });
      const to = `${nameOfBot(p, t, a.bot)}${parcel.space === run.space ? '' : ` in ${parcel.space}`}`;
      say(p, t, { threadId: run.threadId, runId, text: `Gave to ${to}: ${title}`, origin: 'agent' });
      return {
        content: facts({ taskId: task.id, state: 'open' }),
        ...{ origin: 'system', labels: unionLabels(labelsOfCaller(t, run), NONE) },
      };
    });
  }

  #pack(r: Reader, a: HandoffArgs, ctx: Pick<ToolContext, 'runId'>): Parcel {
    const run = callerOf(r, ctx);
    const space = a.space ?? run.space;
    if (a.body === undefined && a.taskId === undefined && a.forwardMessageId === undefined)
      throw new XinuError('invalid_argument', 'say what it is about: body, taskId or forwardMessageId');
    if (a.bot === run.bot && space === run.space)
      throw cycle('a bot does not hand a thing to itself; do it, or start a run with spawn_task');
    requireBot(r, this.#p.roster(), a.bot, space);
    const forwarded = a.forwardMessageId === undefined ? null : forwardedIn(r, run, a.forwardMessageId);
    const existing = a.taskId === undefined ? null : ownTask(r, run, a.taskId);
    const alone = forwarded !== null && existing === null && a.body === undefined && a.title === undefined;
    const text = [existing?.body.text, a.body].filter((x) => x !== undefined && x !== '').join('\n\n');
    const named = a.title ?? existing?.title ?? (forwarded === null ? firstLine(text) : FORWARDED);
    const crossing = space !== run.space;
    // The owner's own words alone carry nothing of the talk in which they stood (rule 13).
    const from = alone && forwarded.isPure ? NONE : labelsOfCaller(r, run);
    const labels = unionLabels(
      unionLabels(from, forwarded?.labels ?? NONE),
      unionLabels(existing?.labels ?? NONE, { ...NONE, spaces: [space] }),
    );
    return {
      ...{ space, title: named, text, forwarded, existing, labels },
      origin: alone && forwarded.isPure ? 'owner' : originOf(labels),
      crosses: crossing && !(alone && forwarded.isPure),
    };
  }
}

/** Both spaces, the receiving bot, and what is named beside the text. */
const targetOf = (bot: string, from: string, x: Parcel): JsonObject => ({
  ...{ bot, space: x.space, fromSpace: from, crosses: x.crosses },
  ...(x.existing === null ? {} : { taskId: x.existing.id }),
  ...(x.forwarded === null ? {} : { forwardMessageId: x.forwarded.id }),
});
const wordsOf = (x: Parcel): string =>
  [x.text, ...(x.forwarded === null ? [] : [x.forwarded.text])].filter((s) => s !== '').join('\n\n');
const payloadOf = (x: Parcel): Uint8Array =>
  new TextEncoder().encode(JSON.stringify({ text: `${x.title}\n\n${wordsOf(x)}` }));

/** The owner has allowed these words for that space, and nothing that has come since. */
function requireSame(x: Parcel, { approved }: Pick<ToolContext, 'approved'>): void {
  if (approved === undefined)
    throw new XinuError('policy_blocked', 'what goes to another space is asked about first', {
      reason: 'crosses_spaces',
    });
  if (Buffer.compare(approved.payload, payloadOf(x)) !== 0 || approved.target['space'] !== x.space)
    throw new XinuError('conflict', 'it has changed since it was allowed, so nothing was handed on');
}

/** `named`: an id, or `last` for the newest one that this run was given, whose id no model has seen. */
function forwardedIn(r: Reader, run: Run, named: string): Forwarded {
  const row = r
    .prepare(
      `SELECT m.id, m.blocks, d.kind FROM messages m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.thread_id = ?1 AND m.role = 'owner' AND (m.id = ?2 OR (?2 = 'last' AND m.run_id = ?3))
       ORDER BY m.n DESC LIMIT 1`,
    )
    .get([run.threadId, named, run.id]);
  if (row === undefined)
    throw new XinuError('not_found', 'the owner has written no such message here', {
      field: 'forwardMessageId',
    });
  const id = String(row['id']);
  const blocks = JSON.parse(String(row['blocks'])) as MessageBlock[];
  const own = blocks.every(
    (b) =>
      b.type === 'text' &&
      (b.inputKind === 'typed' || b.inputKind === 'spoken') &&
      (b.ranges ?? []).length === 0,
  );
  return {
    ...{ id, text: textOf(blocks), labels: labelsOfParts(messageParts(blocks)) },
    // A program can write as a command line (R-264), so there is no telling whose words those are.
    isPure: own && (row['kind'] === 'phone' || row['kind'] === 'mac'),
  };
}
const textOf = (blocks: readonly MessageBlock[]): string =>
  blocks
    .flatMap((b) => (b.type === 'text' ? [b.text] : b.type === 'attachment' ? [`[file: ${b.name}]`] : []))
    .join('\n');

/** An open one of this bot in this space that nobody has been given yet. */
function ownTask(r: Reader, run: Run, id: string): Task {
  const task = findTask(r, id);
  if (task === null || task.space !== run.space || task.toBot !== run.bot)
    throw new XinuError('not_found', 'you have no such task here', { field: 'taskId' });
  if (task.state !== 'open' || isHandedOn(task))
    throw new XinuError('conflict', `this task is ${isHandedOn(task) ? 'with another bot' : task.state}`);
  return task;
}
const firstLine = (text: string): string => {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > NAMED ? `${line.slice(0, NAMED - 1)}…` : line;
};
