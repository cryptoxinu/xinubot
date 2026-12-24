import type { Labels, MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { sentencesOf } from '../../memory/pass/own-words.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../../runtime/turn-handlers.ts';
import { TALK } from '../route/cues.ts';
import { ADDRESS, readWords } from '../route/read.ts';
import { spokenPlainly } from '../route/spoken.ts';
import type { Home, Statement } from '../schema/types.ts';
import { type Keep, type KeepParts, type Placed, type Reply, type Where, known } from './keep.ts';
import { isTainted } from './keep-parts.ts';
import type { Proposal } from './proposal.ts';
import { type Said, saidBy } from './said.ts';
import { askedBy, markTaught, openCards, openRows, taughtOf } from './taught.ts';
import { type Brief, type WriterParts, isOfUse, writeUp } from './writer.ts';

/** The homes that this part writes. The others have an owner of their own: memory, the vault, the routines. */
const OURS = new Set<Home>(['task', 'task_rule', 'bot_rule', 'all_bots_rule']);
const NONE: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

export interface TeacherParts extends Pick<KeepParts, 'clock' | 'newId'> {
  store: () => Store;
  log: () => Logger;
  keep: Keep;
  writer: WriterParts;
  /** Names that the writer may find in the owner's words: tools, items of the vault, sites. */
  names: (bot: string, space: string) => Promise<Pick<Brief, 'tools' | 'items' | 'sites'>>;
}
/** What was written for one message: for the tool, and for the note beside the message. */
export interface Taught {
  replies: Reply[];
  messageId: string;
}

const REDO_MS = 7 * 86_400_000;
/** After the transaction that is under way, which no promise can cut into. */
const later = (work: () => Promise<void>): void => void Promise.resolve().then(work);

/** Hears what the owner teaches, has it written up and answers them (R-370 to R-374). */
export class Teacher {
  readonly #p: TeacherParts;
  readonly #stop = new AbortController();
  /** One after the other, so that the second sentence about a task finds what the first has made. */
  #line: Promise<unknown> = Promise.resolve();

  constructor(p: TeacherParts) {
    this.#p = p;
  }
  stop(): void {
    this.#stop.abort();
  }
  async idle(): Promise<void> {
    await this.#line;
  }

  /** Every statement of these messages with its one home, read as the owner meant it in this thread. */
  read(
    r: Reader,
    w: Pick<Where, 'bot' | 'space' | 'threadId'>,
    messageIds: readonly string[],
  ): { said: Said[]; statements: Placed[] } {
    const said = saidBy(r, w.threadId, messageIds);
    const { tasks, last } = this.#p.keep.around(r, w);
    const around = {
      tasks: tasks.map(known),
      recent: last.task,
      last: last.receipt === null ? (last.task === null ? null : ('task' as const)) : last.home,
    };
    return {
      said,
      statements: said.flatMap((s) =>
        readWords(s.words, around).flatMap((x): Placed[] => {
          const placed = { ...x, messageId: s.messageId };
          const items = s.items.filter((i) => i.start >= x.start && i.end <= x.end);
          if (x.home !== 'vault' || items.length === 0) return [placed];
          const to = this.#p.keep.takers(r, w, s.words.slice(x.start, x.end), x);
          // Two results of one sentence: the vault has the value, and the task gets a reference to it.
          return to.length === 0
            ? [placed]
            : [placed, { ...placed, home: 'task_rule', sure: true, gives: { items, tasks: to } }];
        }),
      ),
    };
  }
  /** `Teaching.route` of the lane. */
  route(r: Reader, m: Pick<Where, 'bot' | 'space' | 'threadId'> & { messageIds: string[] }): Statement[] {
    try {
      return this.read(r, m, m.messageIds).statements.map(({ messageId, start, end, home, task }) => ({
        ...{ messageId, start, end, home },
        ...(task === undefined ? {} : { task }),
      }));
    } catch (e) {
      // A message of somebody else teaches nothing (rule 2).
      if (e instanceof XinuError && e.code === 'policy_blocked') return [];
      throw e;
    }
  }

  /** The proposal of the model for each statement that makes a task. It waits for no longer than the writer may take. */
  async #written(w: Where, said: readonly Said[], all: readonly Placed[], signal: AbortSignal) {
    const out = new Map<Placed, Proposal | null>();
    for (const s of all) {
      if (s.home !== 'task' || s.act !== undefined) continue;
      const own = said
        .filter((x) => x.messageId === s.messageId)
        .map((x) => ({ ...x, words: x.words.slice(s.start, s.end) }));
      const task = this.#p
        .store()
        .readTx((r) => this.#p.keep.around(r, w).tasks.find((t) => t.name === s.task) ?? null);
      const names = await this.#p.names(w.bot, w.space);
      const p = await writeUp(this.#p.writer, { ...w, said: own, task, ...names }, signal).catch(
        (e: unknown) => {
          this.#p.log().error('tasks.writer', e, { run: w.runId });
          return null;
        },
      );
      out.set(s, p !== null && isOfUse(p) ? p : null);
    }
    return out;
  }

  /** Does what the statements say, marks each and says it to the owner. Null when nothing could be done. */
  #settle(
    t: Tx,
    w: Where,
    said: readonly Said[],
    all: readonly Placed[],
    written: ReadonlyMap<Placed, Proposal | null>,
    isMeant = false,
  ): Reply[] {
    const known = taughtOf(
      t,
      said.map((s) => s.messageId),
    ).filter((x) => x.state === 'done' || x.state === 'asked');
    const replies: Reply[] = [];
    for (const s of all) {
      if (known.some((x) => x.messageId === s.messageId && x.start < s.end && s.start < x.end)) continue;
      const reply = this.#p.keep.plan(t, w, said, s, written.get(s) ?? null, isMeant)?.(t);
      if (reply === undefined) continue;
      replies.push(reply);
      const card = reply.ask === undefined ? undefined : this.#ask(t, w, reply.ask);
      markTaught(
        t,
        {
          ...{ messageId: s.messageId, start: s.start, end: s.end, home: reply.home },
          ...{ task: reply.task ?? null, state: card === undefined ? 'done' : 'asked' },
          ...(card === undefined ? {} : { card }),
        },
        this.#p.clock.now(),
      );
    }
    this.#say(t, w, replies);
    this.#tell(t, w, replies, all.at(-1)?.messageId);
    return replies;
  }
  #ask(t: Tx, w: Where, ask: NonNullable<Reply['ask']>): { id: string; options: typeof ask.options } {
    const id = t.putCard({
      ...{
        kind: 'question',
        threadId: w.threadId,
        runId: w.runId,
        createdBy: 'engine',
        labels: this.#labels(w),
      },
      body: { prompt: ask.prompt, options: Object.keys(ask.options), allowFreeText: false },
    });
    return { id, options: ask.options };
  }
  readonly #labels = (w: Pick<Where, 'space'>): Labels => ({ ...NONE, spaces: [w.space] });

  /** The short answer with its quiet lines, made by code from what is written (R-371, point 6). */
  #say(t: Tx, w: Where, replies: readonly Reply[]): void {
    const blocks = replies.flatMap((r): MessageBlock[] => [
      ...(r.text === '' ? [] : [{ type: 'text' as const, text: r.text }]),
      ...(r.receipt === undefined ? [] : [r.receipt]),
    ]);
    if (blocks.length === 0) return;
    t.putMessage({
      ...{ role: 'bot', source: 'bot', origin: 'system', threadId: w.threadId, runId: w.runId, blocks },
    });
  }
  #tell(t: Tx, w: Pick<Where, 'bot' | 'threadId'>, replies: readonly Reply[], messageId?: string): void {
    for (const { receipt } of replies) saved(t, w, receipt, messageId);
  }

  // Before the first request of a run.

  /** What code is sure of is written before a model is asked; a message that only teaches needs no model at all. */
  readonly first = async (m: FirstMessage, ctx: HandlerContext): Promise<HandlerAnswer> => {
    const seen = ctx.read((r) => {
      const { said, statements } = this.read(r, m, [m.id]);
      const done = taughtOf(r, [m.id]);
      const w: Where = { ...m, deviceId: deviceOf(r, m.id) ?? '' };
      const todo = statements.filter(
        (s) =>
          OURS.has(s.home) &&
          (s.sure || (s.act !== undefined && s.act !== 'undo')) &&
          !done.some((d) => d.start === s.start) &&
          this.#p.keep.plan(r, w, said, s, null) !== null,
      );
      return { w, said, todo, isAll: said.every((x) => teachesOnly(x, statements, todo)) };
    });
    const { w, said, todo } = seen;
    if (todo.length === 0) return 'pass';
    const written = await this.#written(w, said, todo, ctx.signal);
    const write = (t: Tx): undefined => void this.#settle(t, w, said, todo, written);
    return seen.isAll ? { handled: write } : { also: write };
  };

  // In the turn, by the model that answers.

  /** The tool `skill.teach`: ids of the owner's own messages, and no word of anybody (R-372). */
  async teach(
    w: Where,
    messageIds: string[],
    task: string | undefined,
    signal: AbortSignal,
  ): Promise<Taught> {
    return this.#next(async () => {
      const seen = this.#p.store().readTx((r) => {
        const { said, statements } = this.read(r, w, messageIds);
        const { tasks } = this.#p.keep.around(r, w);
        if (task !== undefined && !tasks.some((t) => t.name === task))
          throw new XinuError('not_found', 'this bot has no task of that name');
        // The model says that it teaches. Where the words name a home, that is it; otherwise the whole message does.
        const todo = said.flatMap((s): Placed[] => {
          const ours = statements.filter((x) => x.messageId === s.messageId && OURS.has(x.home));
          if (ours.length > 0)
            return ours.map((x) =>
              x.home === 'task_rule' && x.task === undefined && task !== undefined ? { ...x, task } : x,
            );
          // A page can talk a model into it. Then the owner's own words have to say that they teach (SEC-362).
          if (isTainted(r, w.threadId))
            throw new XinuError(
              'policy_blocked',
              'this chat has read text from outside, and these words of the owner do not say that they are to be kept: ask the owner',
            );
          const words = sentencesOf(s.words);
          const [first, last] = [words[0], words.at(-1)];
          if (first === undefined || last === undefined) return [];
          return [
            {
              ...{ messageId: s.messageId, start: first.start, end: last.end, sure: true },
              ...(task === undefined ? { home: 'task' as const } : { home: 'task_rule' as const, task }),
            },
          ];
        });
        return { said, todo, device: deviceOf(r, messageIds.at(-1) ?? '') };
      });
      const at = { ...w, deviceId: seen.device ?? w.deviceId };
      const written = await this.#written(at, seen.said, seen.todo, signal);
      signal.throwIfAborted();
      const replies = this.#p.store().tx((t) => this.#settle(t, at, seen.said, seen.todo, written, true));
      return { replies, messageId: seen.said.at(-1)?.messageId ?? '' };
    });
  }

  // After the turn, for what neither did.

  /** Notes what a message teaches that nobody has taken yet, in the transaction of the audit row (rule 1). */
  readonly heard = (
    t: Tx,
    m: {
      messageId: string;
      threadId: string;
      space: string;
      bot: string;
      items: { kind: string; start: number; end: number }[];
    },
  ): void => {
    let statements: Placed[];
    try {
      ({ statements } = this.read(t, m, [m.messageId]));
    } catch (e) {
      if (e instanceof XinuError && e.code === 'policy_blocked') return;
      throw e;
    }
    const done = taughtOf(t, [m.messageId]);
    const now = this.#p.clock.now();
    let open = false;
    for (const s of statements) {
      if (!OURS.has(s.home) || s.setting === true) continue;
      if (done.some((d) => d.start < s.end && s.start < d.end)) continue;
      // What code doubts counts when the reading of the memory pass says so too: it has read the same words.
      const agreed = m.items.some(
        (i) => (i.kind === 'rule' || i.kind === 'procedure') && i.start < s.end && s.start < i.end,
      );
      const isMeant = s.sure || agreed;
      open ||= isMeant;
      markTaught(t, { ...s, state: isMeant ? 'open' : 'left', task: s.task ?? null }, now);
    }
    if (open) later(() => this.redo());
  };
  /** The places in a message that memory keeps nothing of, since they have another home (R-374). */
  readonly elsewhere = (r: Reader, messageId: string): { start: number; end: number }[] =>
    taughtOf(r, [messageId])
      .filter((x) => x.state !== 'left' && x.home !== 'memory')
      .map(({ start, end }) => ({ start, end }));

  /** Works what is open: after a turn, and at a start what a stop has left. */
  redo(): Promise<void> {
    return this.#next(async () => {
      const { store, clock } = this.#p;
      const rows = store().readTx(openRows);
      for (const [messageId, of] of Map.groupBy(rows, (x) => x.messageId)) {
        this.#stop.signal.throwIfAborted();
        const seen = store().readTx((r) => {
          const w = whereOf(r, messageId);
          if (w === null) return null;
          const { said, statements } = this.read(r, w, [messageId]);
          return { w, said, todo: statements.filter((s) => of.some((x) => x.start === s.start)) };
        });
        const old = store().readTx((r) => tooOld(r, messageId, clock.now()));
        if (seen !== null && !old) {
          const written = await this.#written(seen.w, seen.said, seen.todo, this.#stop.signal);
          store().tx((t) => void this.#settle(t, seen.w, seen.said, seen.todo, written));
        }
        store().tx((t) =>
          t
            .prepare("UPDATE taught SET state = 'left' WHERE message_id = ? AND state = 'open'")
            .run([messageId]),
        );
      }
    }).catch((e: unknown) => {
      if (!this.#stop.signal.aborted) this.#p.log().error('tasks.teach', e);
    });
  }

  /** The owner has answered a card of this part. */
  answered(cardId: string): void {
    this.#p.store().tx((t) => {
      const row = askedBy(t, cardId);
      if (row === null) return;
      const w = whereOf(t, row.messageId);
      const card = t.prepare('SELECT state, body FROM cards WHERE id = ?').get([cardId]);
      const { answer } = JSON.parse(String(card?.['body'] ?? '{}')) as { answer?: string };
      const wish =
        answer === undefined || !Object.hasOwn(row.options, answer) ? undefined : row.options[answer];
      const reply =
        w === null || wish === undefined || card?.['state'] !== 'resolved'
          ? null
          : this.#p.keep.chosen(t, w, wish, (id) => saidBy(t, w.threadId, [id]));
      markTaught(
        t,
        { ...row, state: reply === null ? 'left' : 'done', task: reply?.task ?? row.task },
        this.#p.clock.now(),
      );
      if (reply === null || w === null) return;
      this.#say(t, w, [reply]);
      this.#tell(t, w, [reply], row.messageId);
    });
  }
  /** Cards that were answered while nobody listened. */
  redoAnswers(): void {
    for (const id of this.#p.store().readTx(openCards)) this.answered(id);
  }

  #next<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#line.then(() => {
      this.#stop.signal.throwIfAborted();
      return work();
    });
    this.#line = done.catch(() => undefined);
    return done;
  }
}

/** The one event of a change, with ids only. */
export function saved(
  t: Tx,
  w: Pick<Where, 'bot'> & { threadId?: string },
  receipt: Reply['receipt'],
  messageId?: string,
): void {
  if (receipt?.task === undefined || receipt.version === undefined || receipt.change === 'rule') return;
  t.append({
    ...{ type: 'task.saved', ...(w.threadId === undefined ? {} : { threadId: w.threadId }) },
    payload: {
      ...{ bot: w.bot, task: receipt.task, version: receipt.version, change: receipt.change },
      ...(messageId === undefined ? {} : { messageId }),
    },
  });
}

/** Whether every sentence of a message is one that code takes care of, so that no model has anything left to answer. */
function teachesOnly(said: Said, all: readonly Placed[], todo: readonly Placed[]): boolean {
  const mine = all.filter((s) => s.messageId === said.messageId);
  return sentencesOf(said.words).every((x) => {
    const of = mine.find(
      (s) =>
        x.end <= s.end &&
        (s.start <= x.start || (s.start < x.end && ADDRESS.test(said.words.slice(x.start, s.start)))),
    );
    if (of === undefined)
      return TALK.test(spokenPlainly(x.text)) && spokenPlainly(x.text).split(' ').length <= 4;
    if (todo.includes(of)) return true;
    // The vault has taken what stands here, and has said so itself.
    return of.home === 'vault' && said.items.some((i) => i.start >= of.start && i.end <= of.end);
  });
}
const deviceOf = (r: Reader, messageId: string): string | null => {
  const id = r.prepare('SELECT device_id FROM messages WHERE id = ?').get([messageId])?.['device_id'];
  return typeof id === 'string' ? id : null;
};
/** The bot and the space that a message was said to, and the run that took it. */
function whereOf(r: Reader, messageId: string): Where | null {
  const x = r
    .prepare(
      `SELECT h.bot, h.space, m.thread_id, m.run_id, m.device_id FROM messages m JOIN threads h ON h.id = m.thread_id
       WHERE m.id = ? AND m.run_id IS NOT NULL AND m.device_id IS NOT NULL`,
    )
    .get([messageId]);
  if (x === undefined) return null;
  return {
    ...{ bot: String(x['bot']), space: String(x['space']), threadId: String(x['thread_id']) },
    ...{ runId: String(x['run_id']), deviceId: String(x['device_id']) },
  };
}
const tooOld = (r: Reader, messageId: string, now: number): boolean =>
  Number(r.prepare('SELECT created_at FROM messages WHERE id = ?').get([messageId])?.['created_at'] ?? 0) <
  now - REDO_MS;
