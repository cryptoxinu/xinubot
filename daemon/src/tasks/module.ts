import { available, pathOfTask } from './pick/available.ts';
import type { JsonObject, MessageBlock } from '@xinu/proto';
import { onLegOver, onRunOver } from '../engine/registry.ts';
import { type Reader, readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { onQuestion } from '../gateway/asked.ts';
import { mountTaught } from '../gateway/routes/taught.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { promptPart } from '../prompt/parts.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';
import { isGuest } from '../store/guests.ts';
import type { EventRow, Tx } from '../store/index.ts';
import type { QuestionPort, TaskAnswer } from '../tools/cards/ask-owner.ts';
import type { TaskPort } from '../tools/skill/skill.ts';
import type { ToolContext } from '../tools/types.ts';
import { takeValueBack, useOffered } from '../vault/items.ts';
import { usedLine } from '../vault/replaced.ts';
import type { Kind } from '../vault/kinds.ts';
import { closeLegOf, closeRunOf, mendedFor } from './ends/close.ts';
import { answeredEnd, answeredEnds, closeOldEnds, onTaskEnd, withdrawEnd } from './ends/offer.ts';
import { replyInputs } from './inputs/reply.ts';
import { isWaved, ownPart } from './inputs/said.ts';
import {
  type InputValue,
  headOf,
  labelsOfInputs,
  questionFor,
  resolveInputs,
  shownValue,
} from './inputs/resolve.ts';
import { noteOfPart, rulesForPart, taskNote } from './note.ts';
import { keepNotFor, lastTaskRun, saysNotThis } from './pick/not-this.ts';
import { askedByName, startTask, taskOfRun, taskRunsOf, writeInputs } from './pick/runs.ts';
import { checkTask } from './schema/check.ts';
import type { Statement } from './schema/types.ts';
import { spaceOf, taskOf, tasksOf } from './teach/files.ts';
import { callParts } from './teach/call-parts.ts';
import { Keep } from './teach/keep.ts';
import type { Places } from './teach/proposal.ts';
import { accountsFor } from '../browser/new-site.ts';
import { isInQuestion } from './teach/said.ts';
import { type Doubted, TAUGHT, Teacher } from './teach/teacher.ts';
import { registerRecorder } from '../computers/index.ts';
import { SHOWN, ShowMe } from './show/recorder.ts';
import { type ItemToChange, itemOf, namesOfVault, siteOfItem } from './teach/vault-names.ts';
import { dayIn } from '../memory/dates.ts';
import { ownText } from '../engine/stop-words.ts';
import { ownerZone } from '../engine/zone.ts';

/** The first answer of a teaching comes within five seconds (rule 11). */
const FIRST_MS = 5_000;
const NAME = 'tasks';
const provenanceOf = (i: InputValue): JsonObject => ({
  from: i.from,
  ...(i.isOpen === true ? { notSettled: true } : {}),
});

/** Where the sentences of the owner go, what is written of them, and how it is taken back (section 26 of the rulings). */
export interface Teaching {
  /** Each statement of these messages with its one home. A message of anybody else gives none. */
  route(turn: { threadId: string; messageIds: string[] }): Promise<Statement[]>;
  write(req: {
    runId: string;
    messageIds: string[];
    task?: string;
  }): Promise<{ task?: string; version?: string; messageId: string; notSure: string[] }>;
  undo(bot: string, task: string, version: string, deviceId: string): Promise<void>;
}
export interface Tasks extends TaskPort, QuestionPort {
  teaching: Teaching;
  /** What a value for the vault is of when the words before it speak to a task by its name. Null: they do not. */
  itemToChange(r: Reader, at: { thread: string; kind: Kind; before: string }): ItemToChange | null;
  /** An answer of a run as the owner's rules for its tasks want it; as it is when that cannot be told. */
  mended(r: Reader, runId: string, text: string): string;
  /** What the tasks of the bot of a thread are called. */
  titles(r: Reader, thread: string): string[];
}
declare module '../host.ts' {
  interface PortMap {
    tasks: Tasks;
    /** Addresses of places that the owner names: from the list of sites (L89d), a connection or an item of the vault. */
    taskPlaces: (r: Reader, bot: string, space: string) => Places;
  }
}

/** What the owner teaches a bot by talking: picked up, asked for, looked at, changed and forgotten in the same way. */
export function tasksModule(): DaemonModule {
  let start: ((h: Host) => Promise<void>) | null = null;
  let stop: (() => void) | null = null;
  return {
    name: NAME,
    core: false,
    requires: ['homeRepo', 'toolRegistry', 'policy'],
    wants: ['memoryService', 'taskRules'],
    wire(h) {
      const { clock } = h;
      const newId = idMaker(clock);
      const store = () => h.store;
      const home = () => h.port('homeRepo');
      const writer = callParts(h, 'talk');
      const keep = new Keep({
        ...{ clock, newId, home, blobs: () => h.port('blobs') },
        takeValueBack: (t, item, source) => takeValueBack(t, item, source, { audit: h.port('audit'), clock }),
        bots: (r) =>
          h
            .port('roster')
            .list(r)
            .filter((b) => b.state === 'active'),
        useOffered: (t, item, source) =>
          usedLine(t, useOffered(t, item, source, { audit: h.port('audit'), clock }), source),
        places: (r, bot, space) => ({
          // The order of R-498: a kept item of that name, and then what the lists of L89d know.
          siteOf: (name) =>
            siteOfItem(r, space, name) ?? h.optional('taskPlaces')?.(r, bot, space).siteOf(name) ?? null,
          accountsAt: (origin) => accountsFor(r, { space, bot, origin }),
        }),
      });
      const teacher = new Teacher({
        ...{ clock, newId, store, keep, writer, log: () => h.log },
        names: (_bot, space) =>
          Promise.resolve({
            tools: h
              .port('toolRegistry')
              .all()
              .map((t) => t.name),
            ...h.store.readTx((r) => namesOfVault(r, space)),
          }),
      });
      onQuestion(TAUGHT, teacher.question);
      onTaskEnd();
      // "Show me": the one recorder of a take. Where this module is off there is none, and the take is refused.
      const show = new ShowMe({
        ...{ clock, store, keep, log: () => h.log },
        runIn: (computer) => h.optional('computers')?.get(computer).info()?.work?.runId ?? null,
      });
      registerRecorder(show);
      onQuestion(SHOWN, show.question);
      const ready = (): Promise<unknown> => h.need(NAME);

      const view = (r: Reader) => available(r, home());
      onRunOver((t, runId, over) => {
        closeRunOf(t, view, runId, over, clock.now());
      });
      onLegOver((t, runId) => {
        try {
          t.savepoint(() => {
            closeLegOf(t, view, runId);
          });
        } catch (e) {
          h.log.error('tasks.leg', e, { run: runId });
        }
      });
      h.extend('homeRepo', (repo) => repo.addCheck('bots/*/skills/*/task.json', checkTask));
      h.extend('homeRepo', (repo) => repo.addCheck('skills/*/task.json', checkTask));
      h.extend('memoryService', (m) => m.onTeaching(teacher.heard, teacher.elsewhere));
      // What it said is read by the memory pass now, which hands on what teaches. Its answers on cards wait here.
      h.extend('devices', (d) =>
        d.onVouched(
          () =>
            void clock.setTimer(0, () => {
              try {
                teacher.redoAnswers();
                redoEnds();
              } catch (e) {
                h.log.error('tasks.vouched', e);
              }
            }),
        ),
      );
      mountTaught({
        ...{ home, keep },
        spacesOf: (r, bot) => h.port('roster').find(r, bot)?.rights.spaces ?? null,
      });

      // -- Before a model is asked

      registerTurnHandler(
        NAME,
        5,
        async (m, ctx) => {
          if ((await ready()) === 'off') return 'pass';
          if (saysNotThis(m.words) && !ctx.read((r) => isInQuestion(r, m.id))) {
            const last = ctx.read((r) => lastTaskRun(r, m.threadId, m.bot, m.runId));
            if (last !== null) return { handled: (t) => notThis(t, m, last) };
          }
          const answer = await teacher.first(m, ctx);
          if (answer !== 'pass') return answer;
          const task = ctx.read((r) => askedByName(available(r, home()), m.bot, m.space, m.words));
          if (task === null) return 'pass';
          return {
            also(t) {
              const at = { id: newId('trn'), at: clock.now(), view: available(t, home()) };
              startTask(t, { ...at, bot: m.bot, task: task.name, threadId: m.threadId, runId: m.runId });
            },
          };
        },
        { ms: FIRST_MS },
      );
      promptPart(
        'volatile',
        async ({ runId }) => {
          if ((await ready()) === 'off') return { task: '', labels: labelsOfInputs([], '') };
          return h.store.readTx((r) => {
            const run = readRun(r, runId);
            // What waits for this run is not marked with it before the first answer.
            const messageIds = r
              .prepare(
                `SELECT id FROM messages WHERE role = 'owner'
                   AND (run_id = ?1 OR (run_id IS NULL AND thread_id = ?2)) ORDER BY n`,
              )
              .all([runId, run.threadId])
              .map((x) => String(x['id']));
            const read = doubtsIn(r, run, messageIds);
            const inputs = taskRunsOf(r, runId).flatMap((x) => x.inputs);
            const note = taskNote(r, home(), { ...run, runId }, { messageIds, ...read });
            // Here and not in its order, so that they stand in each of its requests and no notes shorten them. Whoever
            // the owner has called into a talk does nothing of its work.
            // Policy still applies UNREAD_RULES to this work if the optional reader is away.
            const above = isGuest(run) ? [] : (h.optional('taskRules')?.above(r, runId, clock.now()) ?? []);
            return {
              task: noteOfPart(rulesForPart(above), note),
              labels: labelsOfInputs(inputs, run.space),
            };
          });
        },
        ['task'],
      );
      /** The sentences of these messages that may teach and that code is not sure of; none when somebody else speaks. */
      const doubtsIn = (
        r: Reader,
        w: { bot: string; space: string; threadId: string },
        ids: string[],
      ): { doubts: Doubted[]; changes: string[] } => {
        const none = { doubts: [], changes: [] };
        try {
          const theirs = ids.filter((id) => !isInQuestion(r, id));
          if (theirs.length === 0) return none;
          const { doubts, changes } = teacher.read(r, w, theirs);
          return { doubts, changes };
        } catch (e) {
          if (e instanceof XinuError && e.code === 'policy_blocked') return none;
          throw e;
        }
      };

      /** The words that had started the task become a case that it is not for, and the bot says so. */
      function notThis(
        t: Tx,
        m: { id: string; threadId: string; bot: string; runId: string },
        last: { runId: string; task: string; words: string },
      ): undefined {
        withdrawEnd(t, last.runId);
        const deviceId = String(
          t.prepare('SELECT device_id FROM messages WHERE id = ?').get([m.id])?.['device_id'],
        );
        const task = keepNotFor(t, home(), { bot: m.bot, deviceId }, last);
        const text =
          task === null
            ? 'All right. What did you mean?'
            : `All right, that was not for **${task.title}**. What did you mean?`;
        t.putMessage({
          ...{ role: 'bot', source: 'bot', origin: 'system', threadId: m.threadId, runId: m.runId },
          blocks: [{ type: 'text', text }],
        });
      }

      // -- In a run

      /** The first task of a run that waits for inputs, with what the owner taught. */
      const open = (r: Reader, runId: string) => {
        const run =
          taskRunsOf(r, runId).find((x) => x.missing.length > 0 || x.asked) ?? taskRunsOf(r, runId)[0];
        const task = run === undefined ? null : taskOfRun(available(r, home()), run);
        return run === undefined || task === null ? null : { run, task };
      };
      h.provide('tasks', {
        close(ctx, said) {
          h.store.tx((t) => {
            h.optional('taskRules')?.close(t, ctx.runId, said, clock.now());
          });
        },
        async teach(ctx, ask) {
          const run = h.store.readTx((r) => readRun(r, ctx.runId));
          if (run.source !== 'owner' || run.parentId !== undefined || run.automation !== undefined)
            throw new XinuError('policy_blocked', 'only the owner teaches, in a chat of theirs', {
              reason: 'not_the_owner',
            });
          const w = {
            bot: ctx.bot,
            space: ctx.space,
            threadId: ctx.threadId,
            runId: ctx.runId,
            deviceId: '',
          };
          const { replies, messageId } = await teacher.teach(w, ask, ctx.signal);
          const id = replies.find((x) => x.task !== undefined)?.task;
          // The model calls a task by its folder, as the index of the skills does.
          const name =
            id === undefined
              ? undefined
              : h.store.readTx((r) => taskOf(available(r, home()), ctx.bot, id)?.name);
          return {
            ...(name === undefined ? {} : { task: name }),
            ...{ messageId, said: replies.map((x) => x.text || (x.ask?.prompt ?? '')) },
          };
        },
        loaded(ctx, name, origin) {
          const row = h.store.tx((t) => {
            const at = { id: newId('trn'), at: clock.now(), view: available(t, home()) };
            if (
              spaceOf(at.view, ctx.bot, name) !== ctx.space ||
              (origin === 'shared') !== pathOfTask(at.view, ctx.bot, name).startsWith('skills/')
            )
              return null;
            return startTask(t, {
              ...at,
              bot: ctx.bot,
              task: name,
              threadId: ctx.threadId,
              runId: ctx.runId,
            });
          });
          if (row === null) return null;
          const inputs: JsonObject = Object.fromEntries(
            row.inputs.map((i) => [i.name, { value: i.value, ...provenanceOf(i) }]),
          );
          const labels = labelsOfInputs(row.inputs, ctx.space);
          return {
            head: headOf(row.json.title, row.inputs),
            inputs,
            missing: row.missing,
            labels,
            ...(row.asItWas === undefined ? {} : { pinned: row.asItWas }),
          };
        },
        question(runId, prompt) {
          return h.store.tx((t) => {
            const now = open(t, runId);
            if (now === null) return null;
            const { run, task } = now;
            if (run.asked && run.again !== 'open')
              throw new XinuError(
                'policy_blocked',
                `the owner was asked once in this run already. Leave out what is open (${run.missing.join(', ') || 'nothing'}) and say so in the result`,
                { reason: 'second_question' },
              );
            writeInputs(t, run, { ...run, asked: true, ...(run.asked ? { again: 'used' } : {}) });
            return run.missing.length === 0
              ? prompt
              : questionFor(task, run.missing, run.inputs, run.maybe, run.refused);
          });
        },
        answered: (ctx, answer) => answered(ctx, answer),
        itemToChange(r, { thread, ...at }) {
          const tasks = tasksIn(r, thread);
          return tasks === null ? null : itemOf(r, tasks, at);
        },
        mended(r, runId, text) {
          try {
            return mendedFor(r, view, runId, text);
          } catch (e) {
            h.log.error('tasks.mend', e, { run: runId });
            return text;
          }
        },
        titles: (r, thread) => tasksIn(r, thread)?.map((x) => x.title) ?? [],
        teaching: {
          route: (turn) =>
            Promise.try(() =>
              h.store.readTx((r) => {
                const x = r.prepare('SELECT bot, space FROM threads WHERE id = ?').get([turn.threadId]);
                return teacher.route(r, { ...turn, bot: String(x?.['bot']), space: String(x?.['space']) });
              }),
            ),
          async write({ runId, messageIds, task }) {
            const { bot, space, threadId } = h.store.readTx((r) => readRun(r, runId));
            const w = { bot, space, threadId, runId, deviceId: '' };
            const { replies, messageId } = await teacher.teach(
              w,
              { messageIds, ...(task === undefined ? {} : { task }) },
              new AbortController().signal,
            );
            const [first] = replies;
            return {
              ...(first?.task === undefined ? {} : { task: first.task }),
              ...(first?.receipt?.version === undefined ? {} : { version: first.receipt.version }),
              ...{ messageId, notSure: (first?.receipt?.lines ?? []).map((l) => l.text) },
            };
          },
          undo: (bot, task, version, deviceId) =>
            Promise.try(() => void h.store.tx((t) => keep.undo(t, { bot, deviceId }, task, version))),
        },
      });
      /** Reads the answer to the one question: by code where it can, by one call for the rest (rule 24). */
      function tasksIn(r: Reader, thread: string): ReturnType<typeof tasksOf> | null {
        const x = r.prepare('SELECT bot, space FROM threads WHERE id = ?').get([thread]);
        return x === undefined ? null : tasksOf(available(r, home()), String(x['bot']), String(x['space']));
      }
      async function answered(ctx: ToolContext, answer: string): Promise<TaskAnswer | null> {
        const now = h.store.readTx((r) => open(r, ctx.runId));
        if (now === null) return null;
        const { run, task } = now;
        const today = h.store.readTx((r) => dayIn(clock.now(), ownerZone(r)));
        const {
          values: known,
          maybe,
          refused: declined,
        } = await replyInputs(writer, ctx, task.inputs, run, answer, today);
        const stillRefused = (run.refused ?? []).filter((name) => !known.some((i) => i.name === name));
        const refused = [...new Set([...stillRefused, ...declined])];
        const after = h.store.tx((t) => {
          const { bot, space, threadId, runId } = ctx;
          const next = resolveInputs(
            t,
            task,
            { bot, space, threadId, runId, at: clock.now() },
            [...run.inputs.filter((i) => i.from === 'answer'), ...known],
            refused,
          );
          // Ask about every budget still in doubt in one go, including after a partial answer.
          const left = next.missing.filter((name) => !refused.includes(name));
          const budget = task.inputs.some((i) => i.type === 'money' && left.includes(i.name));
          const isOpen =
            run.again === undefined &&
            left.length > 0 &&
            (budget || (run.missing.every((name) => left.includes(name)) && !isWaved(ownPart(answer))));
          writeInputs(t, run, {
            ...next,
            asked: true,
            maybe: isOpen ? maybe.filter((i) => left.includes(i.name)) : [],
            ...(run.refused !== undefined || refused.length > 0 ? { refused } : {}),
            ...(isOpen ? { again: 'open' } : {}),
          });
          return { ...next, isOpen };
        });
        ctx.progress(headOf(task.title, after.inputs));
        const taskResult = {
          inputs: Object.fromEntries(after.inputs.map((i) => [i.name, shownValue(i.value)])),
          provenance: Object.fromEntries(after.inputs.map((i) => [i.name, provenanceOf(i)])),
          leftOpen: after.missing,
          ...(after.missing.length === 0
            ? {}
            : {
                note: after.isOpen
                  ? `Ask once more: ${questionFor(task, after.missing, after.inputs, maybe, refused)}`
                  : 'Do not ask again: leave it out and say so in the result.',
              }),
        };
        return { task: taskResult, labels: labelsOfInputs(after.inputs, ctx.space) };
      }

      // -- After a turn

      /** A button at the end of a run was pressed. */
      function endAnswered(cardId: string): void {
        h.store.tx((t) => {
          answeredEnd(t, cardId, (at, runId) => h.port('signals').goOn(at, runId));
        });
      }
      function redoEnds(): void {
        for (const id of h.store.readTx(answeredEnds)) endAnswered(id);
      }
      const isOver = (state: string | undefined): boolean =>
        state !== undefined && !['queued', 'running', 'needs_owner'].includes(state);

      /** Codes that the owner has said, until a run has the message: a bot at work takes it up when it is done. */
      let codes: { messageId: string; item: string }[] = [];
      function giveCodes(): void {
        if (codes.length === 0) return;
        const now = codes;
        codes = [];
        const left = h.store.tx((t) =>
          now.filter(({ messageId, item }) => isThere(t, messageId) && !teacher.codeSaid(t, messageId, item)),
        );
        codes.push(...left);
      }
      const isThere = (r: Reader, messageId: string): boolean =>
        r.prepare('SELECT 1 FROM messages WHERE id = ?').get([messageId]) !== undefined;
      function saw(events: readonly EventRow[]): void {
        for (const e of events) {
          const p = e.payload as {
            card?: { id: string; kind: string; state: string };
            state?: string;
            chip?: { item: string };
            messageId?: string;
            message?: {
              id: string;
              role: string;
              runId?: string;
              threadId?: string;
              blocks?: MessageBlock[];
            };
          };
          if (e.type === 'vault.saved' && p.chip !== undefined && p.messageId !== undefined) {
            codes.push({ messageId: p.messageId, item: p.chip.item });
          } else if (e.type === 'card.updated' && p.card?.kind === 'question' && p.card.state !== 'open') {
            teacher.answered(p.card.id);
            endAnswered(p.card.id);
          } else if (e.type === 'run.state' && isOver(p.state) && e.threadId !== undefined) {
            const { threadId } = e;
            h.store.tx((t) => {
              closeOldEnds(t, threadId);
            });
          } else if (
            e.type === 'message.created' &&
            p.message?.role === 'owner' &&
            p.message.runId !== undefined
          )
            stoppedBy(p.message.id, p.message.runId);
        }
        giveCodes();
      }
      /** "Not this" while the task runs has stopped it (`engine/stop-words.ts`); the words are kept with the task. */
      function stoppedBy(id: string, runId: string): void {
        h.store.tx((t) => {
          const run = readRun(t, runId);
          const blocks = t.prepare('SELECT blocks FROM messages WHERE id = ?').get([id])?.['blocks'];
          const words = ownText(JSON.parse(String(blocks ?? '[]')) as MessageBlock[]);
          if (words === null || !saysNotThis(words) || isInQuestion(t, id)) return;
          const last = lastTaskRun(t, run.threadId, run.bot, runId);
          if (last?.runId === runId) notThis(t, { id, runId, threadId: run.threadId, bot: run.bot }, last);
        });
      }
      let unfollow: (() => void) | null = null;
      start = async () => {
        unfollow ??= h.store.onCommit((events) => {
          try {
            saw(events);
          } catch (e) {
            h.log.error('tasks.follow', e);
          }
        });
        teacher.redoAnswers();
        redoEnds();
        await teacher.redo();
      };
      stop = () => {
        unfollow?.();
        teacher.stop();
        show.stop();
      };
    },
    work: async (h) => {
      await h.need('bots');
      await start?.(h);
    },
    stop() {
      stop?.();
      return Promise.resolve();
    },
  };
}
