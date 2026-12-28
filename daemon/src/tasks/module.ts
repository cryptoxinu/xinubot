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
import type { QuestionPort } from '../tools/cards/ask-owner.ts';
import type { TaskPort } from '../tools/skill/skill.ts';
import type { ToolContext } from '../tools/types.ts';
import { takeValueBack, useOffered } from '../vault/items.ts';
import { usedLine } from '../vault/replaced.ts';
import type { Kind } from '../vault/kinds.ts';
import { closeLegOf, closeRunOf, mendedFor } from './ends/close.ts';
import { answeredEnd, answeredEnds, closeOldEnds, onTaskEnd, withdrawEnd } from './ends/offer.ts';
import { valuesFrom } from './inputs/ask.ts';
import {
  type InputValue,
  headOf,
  labelsOfInputs,
  questionFor,
  resolveInputs,
  shownValue,
} from './inputs/resolve.ts';
import { valueIn } from './inputs/values.ts';
import { noteOfPart, rulesForPart, taskNote } from './note.ts';
import { keepNotFor, lastTaskRun, saysNotThis } from './pick/not-this.ts';
import { askedByName, startTask, taskRunsOf, writeInputs } from './pick/runs.ts';
import { checkTask } from './schema/check.ts';
import type { Statement } from './schema/types.ts';
import { taskOf, tasksOf } from './teach/files.ts';
import { callParts } from './teach/call-parts.ts';
import { Keep } from './teach/keep.ts';
import type { Places } from './teach/proposal.ts';
import { isInQuestion } from './teach/said.ts';
import { type Doubted, TAUGHT, Teacher } from './teach/teacher.ts';
import { type ItemToChange, itemOf, namesOfVault, siteOfItem } from './teach/vault-names.ts';
import { holds, plain } from '../memory/tombstones.ts';
import { dayIn } from '../memory/dates.ts';
import { ownText } from '../engine/stop-words.ts';
import { ownerZone } from '../engine/zone.ts';

/** The first answer of a teaching comes within five seconds (rule 11). */
const FIRST_MS = 5_000;
const NAME = 'tasks';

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
    requires: ['homeRepo', 'toolRegistry', 'policy', 'taskRules'],
    wants: ['memoryService'],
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
      const ready = (): Promise<unknown> => h.need(NAME);

      const view = (r: Reader) => home().view(r);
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
          const task = ctx.read((r) => askedByName(home().view(r), m.bot, m.space, m.words));
          if (task === null) return 'pass';
          return {
            also(t) {
              const at = { id: newId('trn'), at: clock.now(), view: home().view(t) };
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
            const above = isGuest(run) ? [] : h.port('taskRules').above(r, runId, clock.now());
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
        const task = run === undefined ? null : taskOf(home().view(r), run.bot, run.task);
        return run === undefined || task === null ? null : { run, task };
      };
      h.provide('tasks', {
        close(ctx, said) {
          h.store.tx((t) => {
            h.port('taskRules').close(t, ctx.runId, said, clock.now());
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
            id === undefined ? undefined : h.store.readTx((r) => taskOf(home().view(r), ctx.bot, id)?.name);
          return {
            ...(name === undefined ? {} : { task: name }),
            ...{ messageId, said: replies.map((x) => x.text || (x.ask?.prompt ?? '')) },
          };
        },
        loaded(ctx, name) {
          const row = h.store.tx((t) => {
            const at = { id: newId('trn'), at: clock.now(), view: home().view(t) };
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
            row.inputs.map((i) => [
              i.name,
              { value: i.value, from: i.from, ...(i.isOpen === true ? { notSettled: true } : {}) },
            ]),
          );
          const labels = labelsOfInputs(row.inputs, ctx.space);
          return { head: headOf(row.json.title, row.inputs), inputs, missing: row.missing, labels };
        },
        question(runId, prompt) {
          return h.store.tx((t) => {
            const now = open(t, runId);
            if (now === null) return null;
            const { run, task } = now;
            if (run.asked)
              throw new XinuError(
                'policy_blocked',
                `the owner was asked once in this run already. Leave out what is open (${run.missing.join(', ') || 'nothing'}) and say so in the result`,
                { reason: 'second_question' },
              );
            writeInputs(t, run, { ...run, asked: true });
            return run.missing.length === 0 ? prompt : questionFor(task, run.missing, run.inputs);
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
        return x === undefined ? null : tasksOf(home().view(r), String(x['bot']), String(x['space']));
      }
      async function answered(ctx: ToolContext, answer: string): Promise<JsonObject | null> {
        const now = h.store.readTx((r) => open(r, ctx.runId));
        if (now === null) return null;
        const { run, task } = now;
        const today = h.store.readTx((r) => dayIn(clock.now(), ownerZone(r)));
        // The question of code asked for these too. One of the bot was about something else.
        const inDoubt = run.missing.length === 0 ? [] : run.inputs.filter((i) => i.isOpen === true);
        // Reserve explicitly labelled clauses for their field. Only the rest can answer the missing inputs.
        const labelled = new Map<string, string>();
        const missing = task.inputs.filter((i) => run.missing.includes(i.name));
        const openInputs = task.inputs.filter((i) => inDoubt.some((x) => x.name === i.name));
        // Split sentences as well as clauses, keeping the colon of a label and the punctuation inside amounts.
        const parts = answer.split(/[.!?]\s+|[,;](?!\d)\s*|\n+|\s+(?:and|und)\s+/iu);
        const remaining = parts.filter((part) => {
          const named = openInputs.filter((i) => holds(plain(part), plain(i.name)));
          if (named.length === 0) return true;
          const [only] = named;
          if (named.length === 1 && only !== undefined) {
            const label = new RegExp(RegExp.escape(only.name), 'iu');
            const words = part.replace(label, '').replace(/^[:\s-]+/u, '');
            const value = valueIn(only, words, today) ?? (only.type === 'text' ? words.trim() : null);
            if (value !== null && value !== '') labelled.set(only.name, value.slice(0, 200));
          }
          return false;
        });
        const rest = remaining.length === parts.length ? answer : remaining.join(' ').trim();
        // Only inputs read from the same words compete for a value. A reserved clause has its own occurrence.
        const found = new Map<string, string>();
        for (const i of missing) {
          const value = valueIn(i, rest, today);
          if (value !== null && ![...found.values()].includes(value)) found.set(i.name, value);
        }
        const left = missing.filter((i) => !found.has(i.name));
        const [only] = left;
        const isFree = only !== undefined && ['text', 'place', 'person'].includes(only.type);
        // With one thing to say, the sentence is the answer to it.
        if (left.length === 1 && missing.length === 1 && isFree && rest.trim() !== '')
          found.set(
            only.name,
            rest
              .trim()
              .replace(/[.!]+$/u, '')
              .slice(0, 200),
          );
        else if (left.length > 0 && rest.trim() !== '') {
          const of = { runId: ctx.runId, bot: ctx.bot, space: ctx.space, threadId: ctx.threadId };
          for (const [name, value] of await valuesFrom(writer, of, rest, left, ctx.signal))
            if (![...found.values()].includes(value)) found.set(name, value);
        }
        for (const [name, value] of labelled) found.set(name, value);
        // A separate clause may also confirm the value the question showed.
        for (const i of inDoubt)
          if (
            !found.has(i.name) &&
            remaining.some((part) => plain(part) === plain(i.value)) &&
            ![...found.values()].some((v) => holds(plain(v), plain(i.value))) &&
            missing.every((m) => valueIn(m, i.value, today) === null)
          )
            found.set(i.name, i.value);
        const known: InputValue[] = [...found].map(([name, value]) => ({ name, value, from: 'answer' }));
        const after = h.store.tx((t) => {
          const { bot, space, threadId, runId } = ctx;
          const next = resolveInputs(t, task, { bot, space, threadId, runId, at: clock.now() }, [
            ...run.inputs.filter((i) => i.from === 'answer'),
            ...known,
          ]);
          writeInputs(t, run, { ...next, asked: true });
          return next;
        });
        ctx.progress(headOf(task.title, after.inputs));
        return {
          inputs: Object.fromEntries(after.inputs.map((i) => [i.name, shownValue(i.value)])),
          leftOpen: after.missing,
          ...(after.missing.length === 0
            ? {}
            : { note: 'Do not ask again: leave it out and say so in the result.' }),
        };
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

      function saw(events: readonly EventRow[]): void {
        for (const e of events) {
          const p = e.payload as {
            card?: { id: string; kind: string; state: string };
            state?: string;
            message?: {
              id: string;
              role: string;
              runId?: string;
              threadId?: string;
              blocks?: MessageBlock[];
            };
          };
          if (e.type === 'card.updated' && p.card?.kind === 'question' && p.card.state !== 'open') {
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
