import type { Labels, MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { vaultTalk } from '../../vault/visibility.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../../runtime/turn-handlers.ts';
import { putQuestion } from '../../gateway/asked.ts';
import type { QuestionKind } from '../../gateway/ports.ts';
import { TALK } from '../route/cues.ts';
import { LIMITS } from '../schema/check.ts';
import {
  ADDRESS,
  addressedTo,
  type Doubt,
  type KnownRule,
  type ReadStatement,
  readMessage,
  sentencesIn,
} from '../route/read.ts';
import { dictatedIn } from '../route/dictated.ts';
import { mayTakeBack } from '../route/taking-back.ts';
import { spokenPlainly } from '../route/spoken.ts';
import { bare, isDoubtful } from '../route/sure.ts';
import { holdsTask, sentencesAsked } from './asked.ts';
import { type About, isEvident } from './evident.ts';
import { leftOver, saysNothingElse } from './items.ts';
import { MAX_OWN } from '../../skills/library.ts';
import type { Home, Statement } from '../schema/types.ts';
import { type Keep, type KeepParts, type Placed, type Reply, type Where, type Wish, known } from './keep.ts';
import { isAskedFirst } from './keep-parts.ts';
import { usesIn } from './offered.ts';
import { justTaught } from './last.ts';
import { type Proposal, missedBy } from './proposal.ts';
import { type ReadIn, type Said, isInQuestion, saidBy, waitedForOwner } from './said.ts';
import { type Did, wentWell } from './from-run.ts';
import { HOME_OF, type TeachAsk, TEACH_AS } from './kinds.ts';
import {
  type TaughtRow,
  askedBy,
  earlierQuestions,
  markTaught,
  openCards,
  openRows,
  taughtOf,
} from './taught.ts';
import { wordsAt } from './evidence.ts';
import { pointsAtWork, savesWork } from './undoing.ts';
import { type Brief, WRITER_MS, type WriterParts, isOfUse, writeUp } from './writer.ts';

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

/** A sentence of the owner that code is not sure of. */
export type Doubted = Doubt & { messageId: string; words: string };

const REDO_MS = 7 * 86_400_000;
/** In less than this no model answers. */
const LEAST_MS = 500;
/** The words of a statement alone, as the writer sees them. */
function partOf(s: Said, { start, end }: Pick<Placed, 'start' | 'end'>): Said {
  const moved = <T extends { start: number; end: number }>(all: readonly T[]): T[] =>
    all
      .filter((x) => x.start >= start && x.end <= end)
      .map((x) => ({ ...x, start: x.start - start, end: x.end - start }));
  return { ...s, words: s.words.slice(start, end), items: moved(s.items), masked: moved(s.masked) };
}
const lettersIn = (parts: readonly string[]): number => parts.join('').length;
/** The kind of the questions of this part. */
export const TAUGHT = 'taught';
const GONE = 'What this was about is not there any more, so nothing was changed.';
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

  /** Every statement of these messages with its one home, and what code leaves to the model that answers. */
  read(
    r: Reader,
    w: Pick<Where, 'bot' | 'space'> & ReadIn,
    messageIds: readonly string[],
  ): { said: Said[]; statements: Placed[]; doubts: Doubted[]; changes: string[] } {
    const said = saidBy(r, w, messageIds);
    const { tasks, last, rules } = this.#p.keep.around(r, w);
    const around = {
      tasks: tasks.map(known),
      recent: last.task,
      last: last.receipt === null ? (last.task === null ? null : ('task' as const)) : last.home,
      fresh: last.isFresh,
      rules: [
        ...tasks.flatMap((t) =>
          t.rules.map((x): KnownRule => ({ home: 'task_rule', task: t.name, words: x.words })),
        ),
        ...rules.map((x): KnownRule => ({ home: x.home, words: x.words })),
      ],
    };
    const doubts: Doubted[] = [];
    const statements = said.flatMap((s): Placed[] => {
      if (s.announced === undefined && s.items.length === 0 && savesWork(s.words))
        return [{ home: 'task', sure: true, messageId: s.messageId, start: 0, end: s.words.length }];
      const read = readMessage(s.words, {
        ...around,
        ...{ hasMore: s.hasMore === true, isAnnounced: s.announced !== undefined },
      });
      const { messageId } = s;
      doubts.push(...read.doubts.map((d) => ({ ...d, messageId, words: s.words.slice(d.start, d.end) })));
      return withKept(s, read.statements).flatMap((x): Placed[] => {
        const items = s.items.filter((i) => i.start >= x.start && i.end <= x.end);
        const words = s.words.slice(x.start, x.end);
        // "Change Trip search: the password is ...": the value is in the vault, and nothing else is said.
        const isOnlyGiven = items.length > 0 && x.home === 'task_rule' && saysNothingElse(words, items);
        const placed: Placed = { ...x, ...(isOnlyGiven ? { home: 'vault' as const } : {}), messageId };
        if (placed.home !== 'vault' || items.length === 0) return [placed];
        const to =
          isOnlyGiven && x.task !== undefined
            ? [x.task]
            : this.#p.keep.takers(r, w, words, { ...x, home: 'vault' });
        if (to.length === 0) return [placed];
        // Two results of one sentence: the vault has the value, and the task gets a reference to it. Code gives it when
        // the sentence says nothing beside that.
        const takers = tasks.filter((t) => to.includes(t.name));
        const sure =
          x.mayBeText !== true &&
          ((isOnlyGiven && x.sure) ||
            (!isDoubtful(words, bare(words)) && leftOver(words, takers, items) === 0));
        const [only] = to;
        const guess: ReadStatement = {
          ...{ home: 'task_rule', sure, start: x.start, end: x.end },
          ...(to.length === 1 && only !== undefined ? { task: only } : {}),
        };
        const n = sentencesIn(s.words).findIndex((y) => y.start < x.end && x.start < y.end) + 1;
        if (!sure) {
          const without = doubts.filter((d) => d.messageId !== messageId || d.n !== n);
          doubts.splice(0, doubts.length, ...without, {
            n,
            start: x.start,
            end: x.end,
            guess,
            messageId,
            words,
          });
        }
        return [placed, { ...guess, messageId, gives: { items, tasks: to } }];
      });
    });
    // What can be taken back is given to the model by number, and nothing else can be meant by one.
    const mayUndo = last.isFresh || doubts.some((d) => mayTakeBack(d.words.toLowerCase()));
    return { said, statements, doubts, changes: mayUndo ? this.#p.keep.changed(r, w, last) : [] };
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

  /**
   * The proposal of the model for each statement that makes a task, all of them asked at once, since the owner waits for
   * the answer to the whole message. It waits for no longer than the writer may take. What the owner is asked about first
   * is written up once they have tapped.
   */
  async #written(w: Where, said: readonly Said[], all: readonly Placed[], signal: AbortSignal) {
    const tasks = all.filter(
      (s) =>
        s.home === 'task' &&
        s.act === undefined &&
        !said.some((x) => x.messageId === s.messageId && x.hasUnread === true),
    );
    const making = tasks.filter((s) => !isAskedFirst(w, s));
    if (making.length === 0) return new Map<Placed, Proposal | null>();
    const names = await this.#p.names(w.bot, w.space);
    const found = await Promise.all(
      making.map(async (s) => {
        if (pointsAtWork(wordsAt(said, s))) {
          const did = this.#p.store().readTx((r) => this.#p.keep.didBefore(r, w, s.messageId));
          return [
            s,
            did === null || did.task !== null ? null : await this.#ofDone(w, did, names, signal),
          ] as const;
        }
        const own = said.filter((x) => x.messageId === s.messageId).map((x) => partOf(x, s));
        const task = this.#p
          .store()
          .readTx((r) => this.#p.keep.around(r, w).tasks.find((t) => t.name === s.task) ?? null);
        return [s, await this.#wholly({ ...w, said: own, task, ...names }, signal)] as const;
      }),
    );
    return new Map(found);
  }

  /**
   * What the writer makes of a statement. Words of the owner that are not in it go back to it once, within the same time,
   * and the answer that holds more of them counts. What is missing even then is kept as it was said (`madeOf`).
   */
  async #wholly(brief: Brief, signal: AbortSignal): Promise<Proposal | null> {
    const { clock, writer, log } = this.#p;
    const ask = async (b: Brief): Promise<Proposal | null> => {
      const p = await writeUp(writer, b, signal).catch((e: unknown) => {
        log().error('tasks.writer', e, { run: b.runId });
        return null;
      });
      return p !== null && isOfUse(p) ? p : null;
    };
    const began = clock.elapsed();
    const first = await ask(brief);
    const missed = first === null ? [] : missedBy(first, brief.said);
    const ms = WRITER_MS - (clock.elapsed() - began);
    if (missed.length === 0 || ms < LEAST_MS) return first;
    const second = await ask({ ...brief, missed, ms: Math.min(ms, WRITER_MS) });
    return second !== null && lettersIn(missedBy(second, brief.said)) < lettersIn(missed) ? second : first;
  }

  /** The proposal for work that is done: of the words that asked for it, and with no item of the vault to name. */
  async #ofDone(
    w: Where,
    { said, places }: Did,
    names: Pick<Brief, 'tools' | 'sites'>,
    signal: AbortSignal,
  ): Promise<Proposal | null> {
    if (said.some((s) => s.hasUnread === true)) return null;
    const brief = { ...w, said, task: null, ...names, items: [], did: { places } };
    const p = await writeUp(this.#p.writer, brief, signal).catch((e: unknown) => {
      this.#p.log().error('tasks.writer', e, { run: w.runId });
      return null;
    });
    return p === null || p.when === '' ? null : p;
  }

  /**
   * Does what the statements say, marks each and says it to the owner. What cannot be kept is said in one line, and
   * keeps nothing else from being kept.
   */
  #settle(
    t: Tx,
    w: Where,
    said: readonly Said[],
    all: readonly Placed[],
    written: ReadonlyMap<Placed, Proposal | null>,
  ): Reply[] {
    const known = taughtOf(
      t,
      said.map((s) => s.messageId),
    ).filter((x) => x.state === 'done' || x.state === 'asked');
    const replies: Reply[] = [];
    for (const s of all) {
      if (known.some((x) => x.messageId === s.messageId && x.start < s.end && s.start < x.end)) continue;
      const reply = this.#kept(t, w, said, s, written.get(s) ?? null);
      if (reply === null) continue;
      replies.push(reply);
      const card = reply.ask === undefined ? undefined : this.#ask(t, w, said, reply.ask);
      markTaught(
        t,
        {
          ...{ messageId: s.messageId, start: s.start, end: s.end, home: reply.home },
          ...{ task: reply.task ?? null },
          state: reply.isLeft === true ? 'left' : card === undefined ? 'done' : 'asked',
          ...(card === undefined ? {} : { card }),
        },
        this.#p.clock.now(),
      );
    }
    this.#say(t, w, replies);
    this.#tell(t, w, replies, all.at(-1)?.messageId);
    return replies;
  }
  #kept(
    t: Tx,
    w: Where,
    said: readonly Said[],
    s: Placed,
    proposal: Proposal | null,
  ): (Reply & { isLeft?: true }) | null {
    try {
      return t.savepoint(() => {
        const doing = this.#p.keep.plan(t, w, said, s);
        return doing === null ? null : this.#p.keep.carryOut(t, w, said, s, doing, proposal);
      });
    } catch (e) {
      // A full disk or a locked file goes away again; what is too much or too long does not.
      if (!(e instanceof XinuError) || e.retryable) throw e;
      this.#p.log().info('tasks.not_kept', { run: w.runId, error: e.code });
      return { text: notKept(e), home: s.home, isLeft: true };
    }
  }
  #ask(
    t: Tx,
    w: Where,
    said: readonly Said[],
    ask: NonNullable<Reply['ask']>,
  ): { id: string; options: typeof ask.options } {
    const { prompt } = ask;
    const options = Object.keys(ask.options);
    // The preview may be shortened. Compare the full instruction and its target, even on a repeat in a new message.
    const key = (buttons: Record<string, Wish>, messages: readonly Said[]): string => {
      const wishes = Object.values(buttons).map((wish) => {
        if (!('messageId' in wish)) return wish;
        const { messageId, start, end, ...action } = wish;
        return { ...action, words: wordsAt(messages, { messageId, start, end }) };
      });
      return JSON.stringify([w.bot, w.space, prompt, Object.keys(buttons), wishes]);
    };
    const asks = key(ask.options, said);
    for (const old of earlierQuestions(t, w.bot, w.space, prompt))
      if (key(old.options, [old.said]) === asks) t.updateCard(old.id, { state: 'superseded' });
    const id = putQuestion(t, {
      ...{ kind: TAUGHT, asks, prompt, options },
      ...{ threadId: w.threadId, runId: w.runId, labels: this.#labels(w) },
    });
    return { id, options: ask.options };
  }
  readonly #labels = (w: Pick<Where, 'space'>): Labels => ({ ...NONE, spaces: [w.space] });

  /** The owner has said a value that the vault keeps. Never one of a page, a mail or a file: those are no message of theirs. False: no run has the message yet. */
  codeSaid(t: Tx, messageId: string, item: string): boolean {
    const w = whereOf(t, messageId);
    if (w === null) return false;
    // What only one talk may show is named in no task, which every talk of the space can take up.
    if (isInQuestion(t, messageId) || vaultTalk(t, item) !== '') return true;
    const replies = this.#p.keep.codeSaid(t, w, item);
    this.#say(t, w, replies);
    this.#tell(t, w, replies);
    return true;
  }

  /** The short answer with its quiet lines, made by code from what is written (R-371, point 6). */
  #say(t: Tx, w: Where, replies: readonly Reply[]): void {
    const blocks = replies.flatMap((r): MessageBlock[] => [
      ...(r.text === '' ? [] : [{ type: 'text' as const, text: r.text }]),
      ...(r.receipt === undefined ? [] : [r.receipt]),
      ...(r.more ?? []),
    ]);
    if (blocks.length === 0) return;
    t.putMessage({
      ...{ role: 'bot', source: 'bot', origin: 'system', threadId: w.threadId, runId: w.runId, blocks },
    });
  }
  #tell(t: Tx, w: Pick<Where, 'bot' | 'threadId'>, replies: readonly Reply[], messageId?: string): void {
    for (const { receipt, more = [] } of replies)
      for (const x of [receipt, ...more]) saved(t, w, x, messageId);
  }

  // Before the first request of a run.

  /** What code is sure of is written before a model is asked; a message that only teaches needs no model at all. */
  readonly first = async (m: FirstMessage, ctx: HandlerContext): Promise<HandlerAnswer> => {
    if (/^all my bots can do this[.!]?$/iu.test(m.words.trim())) {
      const deviceId = ctx.read((r) => {
        if (isInQuestion(r, m.id)) return null;
        const [said] = saidBy(r, { ...m, own: [m.id] }, [m.id]);
        return said !== undefined &&
          said.announced === undefined &&
          !said.hasMore &&
          said.words.trim() === m.words.trim()
          ? deviceOf(r, m.id)
          : null;
      });
      if (deviceId !== null) {
        const w = { ...m, deviceId };
        return { handled: (t) => void this.#say(t, w, [this.#p.keep.share(t, w)]) };
      }
    }
    const seen = ctx.read((r) => {
      if (isInQuestion(r, m.id)) return null;
      const { said, statements } = this.read(r, { ...m, own: [m.id] }, [m.id]);
      const done = taughtOf(r, [m.id]);
      const w: Where = { ...m, deviceId: deviceOf(r, m.id) ?? '' };
      const todo = statements.filter(
        (s) =>
          OURS.has(s.home) &&
          s.sure &&
          !done.some((d) => d.start === s.start) &&
          this.#p.keep.plan(r, w, said, s) !== null,
      );
      const uses = usesIn(r, m.threadId, said);
      if (uses !== null && !done.some((d) => d.start < uses.placed.end && uses.placed.start < d.end))
        return { w, said, todo: [...todo, uses.placed], isAll: uses.isAll };
      return { w, said, todo, isAll: said.every((x) => teachesOnly(x, statements, todo)) };
    });
    if (seen === null || seen.todo.length === 0) return 'pass';
    const { w, said, todo } = seen;
    const written = await this.#written(w, said, todo, ctx.signal);
    const write = (t: Tx): undefined => void this.#settle(t, w, said, todo, written);
    return seen.isAll ? { handled: write } : { also: write };
  };

  // In the turn, by the model that answers.

  /** The tool `skill.teach`: ids of the owner's own messages, a kind and a number, and no word of anybody (R-372). */
  async teach(w: Where, ask: TeachAsk, signal: AbortSignal): Promise<Taught> {
    return this.#next(async () => {
      const seen = this.#p.store().readTx((r) => {
        const read = this.read(r, w, ask.messageIds);
        const { tasks } = this.#p.keep.around(r, w);
        holdsTask(ask, tasks);
        const taken = taughtOf(r, ask.messageIds).filter((x) => x.state === 'done' || x.state === 'asked');
        const todo = read.said.flatMap((s) => {
          const taught = this.#taughtBefore(r, w, s.messageId);
          return meantIn(s, read.statements, taken, ask, { tasks: tasks.map(known), taught }).map(
            (x): Placed => (s.announced === 'sure' ? { ...x, asks: true } : x),
          );
        });
        return { said: read.said, todo, device: deviceOf(r, ask.messageIds.at(-1) ?? '') };
      });
      const at = { ...w, deviceId: seen.device ?? w.deviceId };
      const written = await this.#written(at, seen.said, seen.todo, signal);
      signal.throwIfAborted();
      const replies = this.#p.store().tx((t) => {
        // The writer took its time, and the task may have run meanwhile. Without a proposal it is written up after the tap.
        const todo = seen.todo.map((x): Placed =>
          x.adds === undefined || x.adds === this.#taughtBefore(t, w, x.messageId) ? x : { ...x, asks: true },
        );
        return this.#settle(t, at, seen.said, todo, written);
      });
      return { replies, messageId: seen.said.at(-1)?.messageId ?? '' };
    });
  }

  /** The name of the task that the answer right before this message has taught, and that nothing was done with since. */
  #taughtBefore(r: Reader, w: Where, messageId: string): string | undefined {
    const id = justTaught(r, w.threadId, messageId);
    return id === null ? undefined : this.#p.keep.around(r, w).tasks.find((t) => t.id === id)?.name;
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
      isEnd?: true;
    },
  ): void => {
    if (m.isEnd === true) return this.#ended(t, m);
    let said: Said[];
    let statements: Placed[];
    try {
      ({ said, statements } = this.read(t, m, [m.messageId]));
    } catch (e) {
      if (e instanceof XinuError && e.code === 'policy_blocked') return;
      throw e;
    }
    const done = taughtOf(t, [m.messageId]);
    const now = this.#p.clock.now();
    let open = false;
    const isLate = waitedForOwner(t, m.messageId);
    const { tasks } = this.#p.keep.around(t, m);
    for (const s of statements) {
      if (!OURS.has(s.home) || s.setting === true) continue;
      if (done.some((d) => d.start < s.end && s.start < d.end)) continue;
      // What code doubts counts when the reading of the memory pass says so too: it has read the same words. It never
      // takes anything away so. Only a doubt about the words warrants a question (R-709).
      const mayAgree = s.act === undefined && s.mayBeText !== true;
      const agreed =
        mayAgree &&
        !pointsAtWork(wordsAt(said, s)) &&
        m.items.some(
          (i) => (i.kind === 'rule' || i.kind === 'procedure') && i.start < s.end && s.start < i.end,
        );
      // "Undo that." was of what stood then. After the owner's word it would hit whatever was changed since.
      const isOver = isLate && s.act !== undefined;
      const isMeant = (s.sure && !isOver) || agreed;
      open ||= isMeant;
      const task = tasks.find((x) => x.name === s.task)?.id ?? null;
      markTaught(t, { ...s, state: isMeant ? 'open' : 'left', task }, now);
    }
    if (open) later(() => this.redo());
  };
  /** The second reading of a talk has found work that may be wanted the same way again: a task by itself (rule 38). */
  #ended(t: Tx, m: Parameters<Teacher['heard']>[1]): void {
    const found = m.items.find((i) => i.kind === 'procedure');
    const w = whereOf(t, m.messageId);
    if (found === undefined || w === null || isInQuestion(t, m.messageId) || this.#wellDone(t, w) === null)
      return;
    const { start, end } = found;
    markTaught(
      t,
      { messageId: m.messageId, start, end, home: 'task', state: 'open', isPickedUp: true },
      this.#p.clock.now(),
    );
    later(() => this.redo());
  }
  #wellDone(r: Reader, w: Where): Did | null {
    const did = this.#p.keep.didIn(r, w, w.runId);
    return did !== null && wentWell(r, w, did) ? did : null;
  }
  /** The places in a message that memory keeps nothing of, since they have another home (R-374). */
  readonly elsewhere = (r: Reader, messageId: string): { start: number; end: number }[] =>
    taughtOf(r, [messageId])
      .filter((x) => x.state !== 'left' && x.home !== 'memory')
      .map(({ start, end }) => ({ start, end }));

  /** Works what is open: after a turn, and at a start what a stop has left. One that fails keeps no other waiting. */
  redo(): Promise<void> {
    return this.#next(async () => {
      const rows = this.#p.store().readTx(openRows);
      for (const [messageId, of] of Map.groupBy(rows, (x) => x.messageId)) {
        this.#stop.signal.throwIfAborted();
        try {
          await this.#again(messageId, of);
        } catch (e) {
          if (this.#stop.signal.aborted) throw e;
          this.#p.log().error('tasks.teach', e);
          // It is tried again at the next chance, when the fault may be gone.
          if (e instanceof XinuError && e.retryable) continue;
        }
        this.#p
          .store()
          .tx((t) =>
            t
              .prepare("UPDATE taught SET state = 'left' WHERE message_id = ? AND state = 'open'")
              .run([messageId]),
          );
      }
    }).catch((e: unknown) => {
      if (!this.#stop.signal.aborted) this.#p.log().error('tasks.teach', e);
    });
  }
  async #again(messageId: string, all: readonly TaughtRow[]): Promise<void> {
    const { store, clock } = this.#p;
    for (const row of all) if (row.isPickedUp) await this.#pickUp(row);
    const of = all.filter((x) => !x.isPickedUp);
    if (of.length === 0) return;
    const seen = store().readTx((r) => {
      // Who has just tapped for it wants it now, however long ago they said it.
      const isOld = !of.some((x) => x.isTapped) && tooOld(r, messageId, clock.now());
      const w = isOld ? null : whereOf(r, messageId);
      if (w === null) return null;
      const { said, statements } = this.read(r, w, [messageId]);
      const { tasks } = this.#p.keep.around(r, w);
      // What a row says was decided once, by a tap or by whoever read it, and is not read anew.
      const todo = of.map((x): Placed => {
        const s = statements.find((y) => y.start === x.start && OURS.has(y.home));
        const placed: Placed = {
          ...s,
          ...{ messageId, start: x.start, end: x.end, home: x.home, sure: s?.sure === true || x.isTapped },
        };
        const task = tasks.find((y) => y.id === x.task)?.name;
        delete placed.task;
        const now = task === undefined ? placed : { ...placed, task };
        // Another reading has agreed with the doubt of code. What the owner's words do not say is still asked.
        return x.isTapped || isClear(now, said, { tasks: tasks.map(known), read: s?.task })
          ? now
          : { ...now, asks: true };
      });
      return { w: of.some((x) => x.isTapped) ? { ...w, tapped: true as const } : w, said, todo };
    });
    if (seen === null) return;
    const written = await this.#written(seen.w, seen.said, seen.todo, this.#stop.signal);
    store().tx((t) => void this.#settle(t, seen.w, seen.said, seen.todo, written));
  }

  async #pickUp(row: TaughtRow): Promise<void> {
    const { store, clock, names, log } = this.#p;
    const w = store().readTx((r) =>
      tooOld(r, row.messageId, clock.now()) ? null : whereOf(r, row.messageId),
    );
    const did = w === null ? null : store().readTx((r) => this.#wellDone(r, w));
    if (w === null || did === null) return;
    const proposal = await this.#ofDone(w, did, await names(w.bot, w.space), this.#stop.signal);
    store().tx((t) => {
      // The owner may have said more about it since.
      const now = this.#wellDone(t, w);
      if (now === null) return;
      let reply: Reply | null;
      try {
        reply = t.savepoint(() => this.#p.keep.pickUp(t, w, now, proposal));
      } catch (e) {
        if (!(e instanceof XinuError) || e.retryable) throw e;
        // Nobody asked for it, so nobody is told that it could not be.
        log().info('tasks.not_picked_up', { run: w.runId, error: e.code });
        return;
      }
      if (reply === null) return;
      markTaught(t, { ...row, state: 'done', task: reply.task ?? null }, clock.now());
      this.#say(t, w, [reply]);
      this.#tell(t, w, [reply], row.messageId);
    });
  }

  /** Over when the message is gone, or every task and rule that a button names. */
  readonly question: QuestionKind = {
    ...{ tells: true, inTalk: true },
    over: (r, { cardId }) => {
      const row = askedBy(r, cardId);
      const w = row === null ? null : whereOf(r, row.messageId);
      const isThere =
        row !== null &&
        w !== null &&
        Object.entries(row.options).some(
          ([option, wish]) => wish.do !== 'nothing' && this.#p.keep.isThere(r, w, { wish, option }),
        );
      return isThere ? null : GONE;
    },
  };
  /** The owner has answered a card of this part. The answer of a device in question waits like what it says (R-541). */
  answered(cardId: string): void {
    this.#p.store().tx((t) => {
      const row = askedBy(t, cardId);
      if (row === null) return;
      const w = whereOf(t, row.messageId);
      const card = t
        .prepare(
          `SELECT c.state, c.body, c.thread_id, d.is_owners FROM cards c LEFT JOIN devices d ON d.id = c.resolved_by
           WHERE c.id = ?`,
        )
        .get([cardId]);
      if (card?.['is_owners'] === 0) return;
      const { answer } = JSON.parse(String(card?.['body'] ?? '{}')) as { answer?: string };
      const wish =
        answer === undefined || !Object.hasOwn(row.options, answer) ? undefined : row.options[answer];
      const isChosen = w !== null && wish !== undefined && card?.['state'] === 'resolved';
      if (isChosen && wish.do === 'learn') {
        // The writer is asked for it, and no transaction waits for a model.
        const { start, end } = wish;
        markTaught(
          t,
          {
            ...row,
            home: 'task',
            start,
            end,
            state: 'open',
            task: wish.task ?? null,
            card: { id: cardId, options: {} },
          },
          this.#p.clock.now(),
        );
        return later(() => this.redo());
      }
      const { messageId } = row;
      const reply = isChosen ? this.#chosen(t, w, { wish, option: answer ?? '', messageId }) : null;
      markTaught(
        t,
        { ...row, state: reply === null ? 'left' : 'done', task: reply?.task ?? row.task },
        this.#p.clock.now(),
      );
      // A tap is answered, also when what it was for is gone.
      if (reply === null && card?.['state'] === 'resolved' && wish !== undefined && wish.do !== 'nothing')
        t.putMessage({
          ...{ role: 'bot', source: 'bot', origin: 'system', threadId: String(card['thread_id']) },
          blocks: [{ type: 'text', text: GONE }],
        });
      if (reply === null || w === null) return;
      this.#say(t, w, [reply]);
      this.#tell(t, w, [reply], row.messageId);
    });
  }
  #chosen(t: Tx, w: Where, on: { wish: Wish; option: string; messageId: string }): Reply | null {
    try {
      return t.savepoint(() => this.#p.keep.chosen(t, w, on, (ids) => saidBy(t, w, ids)));
    } catch (e) {
      if (!(e instanceof XinuError) || e.retryable) throw e;
      return { text: notKept(e), home: 'task' };
    }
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
  if (receipt?.task === undefined || receipt.version === undefined) return;
  const { change } = receipt;
  if (change === 'rule' || change === 'replaced' || change === 'offered' || change === 'kept_own') return;
  t.append({
    ...{ type: 'task.saved', ...(w.threadId === undefined ? {} : { threadId: w.threadId }) },
    payload: {
      ...{ bot: w.bot, task: receipt.task, version: receipt.version, change },
      ...(messageId === undefined ? {} : { messageId }),
    },
  });
}

/** Why something was not kept, in one line and without a word of what it was. */
function notKept(e: XinuError): string {
  if (/ skills of its own that are on/u.test(e.message)) return SO_MANY;
  const { field, limit, taskLimit, unread } = e.details ?? {};
  if (unread === true)
    return 'I could not read all your instructions, so I did not save this change. Please send them again in shorter parts.';
  if (taskLimit === 'steps' || taskLimit === 'rules')
    return `I couldn’t save this teaching. A task can have up to ${LIMITS[taskLimit]} ${taskLimit}. Please split it into smaller tasks.`;
  if (limit !== undefined)
    return 'I could not keep that: the list of your rules is full. Take one out first.';
  if (field === 'the file')
    return 'I could not keep that: this task has grown too long. Take something out of it first.';
  if (/is longer than/u.test(e.message))
    return 'I could not keep that: it is too long. Say it in fewer words.';
  if (/has not between/u.test(e.message))
    return 'I could not keep that: this task is full. Take something out of it first.';
  return 'I could not keep that.';
}
const SO_MANY = `I could not keep that: this bot has ${MAX_OWN} skills already. Forget one that you no longer need first.`;

/**
 * Whether the words of a teaching need no tap. Code was sure of them, or they say themselves that they teach, what it is
 * for and that it lasts. What takes something away is looked at where that is done, and so is a value of the vault.
 */
const isClear = (x: Placed, said: readonly Said[], around: Omit<About, 'message'>): boolean =>
  x.sure ||
  x.act !== undefined ||
  x.gives !== undefined ||
  isEvident(wordsAt(said, x), x, {
    message: said.find((s) => s.messageId === x.messageId)?.words ?? '',
    ...around,
  });

/** What the model means in one message. What code was sure of stays as code read it. */
function meantIn(
  s: Said,
  statements: readonly Placed[],
  known: readonly TaughtRow[],
  { as, task, sentence, change }: TeachAsk,
  { tasks, taught }: Pick<About, 'tasks' | 'taught'>,
): Placed[] {
  const all = sentencesAsked(s.words, sentence);
  // A text for somebody else teaches nothing, whoever says that it does. What only may be one, the model decides.
  const taken = [
    ...known.filter((k) => k.messageId === s.messageId),
    ...dictatedIn(s.words).filter((d) => d.isSure),
  ];
  const isNew = (x: { start: number; end: number }): boolean =>
    !taken.some((k) => k.start < x.end && x.start < k.end);
  const wanted = (sentence === undefined ? all : all.slice(sentence - 1, sentence)).filter(isNew);
  const ours = statements.filter(
    (x) =>
      x.messageId === s.messageId &&
      OURS.has(x.home) &&
      wanted.some((y) => x.start < y.end && y.start < x.end),
  );
  const isAs = (x: Placed): boolean =>
    as === undefined ||
    (x.home === HOME_OF[as].home && x.act === HOME_OF[as].act) ||
    (x.act !== undefined && x.act === HOME_OF[as].act);
  // One reading of the owner's words. Only uncertainty about their scope warrants a question.
  const read = (x: Placed): Placed => {
    if (x.sure) return x;
    if (as === undefined) {
      if (x.act !== undefined)
        throw new XinuError('invalid_argument', `say in "as" what the owner wants: ${TEACH_AS.join(', ')}`);
      return x.home === 'task_rule' && x.task === undefined && task !== undefined ? { ...x, task } : x;
    }
    const { task: guess, to, ...rest } = x;
    const { home, act } = HOME_OF[as];
    delete rest.act;
    const of = task ?? (['task_rule', 'task'].includes(home) && isAs(x) ? guess : undefined);
    return {
      ...rest,
      ...{
        home,
        ...(act === undefined ? {} : { act }),
        ...(act === 'rename' && to !== undefined ? { to } : {}),
        ...(act === 'undo' && change !== undefined ? { change } : {}),
      },
      ...(of === undefined ? {} : { task: of }),
    };
  };
  // An errand reads like a rule of the task that was spoken of last, or like one of the bot: "Call the garage and ask if
  // the van is done.", "Keep the answer short." Whatever the call says that it is, only the owner's words make it one.
  const asked = (x: Placed, was?: string): Placed => {
    if (isClear(x, [s], { tasks, read: was })) return x;
    const isMore = taught !== undefined && isClear(x, [s], { tasks, read: was, taught });
    return isMore ? { ...x, adds: taught } : { ...x, asks: true };
  };
  if (ours.length > 0) return ours.map((x) => asked(read(x), x.home === 'task_rule' ? x.task : undefined));
  // Nothing in the words speaks for a home, and the model says that they teach: then it is all of them that do. With one
  // between them that is left out, only the model can say which it means, and the one between is never kept with them.
  // "Change Rental car:" says which task is meant, and is no word of its rule. An undo may be found by that name.
  const opening = as === 'undo' ? 0 : (addressedTo(s.words, tasks)?.start ?? 0);
  const free = wanted
    .filter((x) => as === 'undo' || !s.words.slice(x.start, x.end).trimEnd().endsWith('?'))
    .filter((x) => x.end > opening);
  const [first, last] = [free[0], free.at(-1)];
  if (first === undefined || last === undefined) return [];
  if (all.some((x) => x.start > first.start && x.end < last.end && !free.includes(x)))
    throw new XinuError('invalid_argument', 'say in "sentence" which sentence of that message teaches');
  const found = read({
    ...{ messageId: s.messageId, start: Math.max(first.start, opening), end: last.end, sure: false },
    ...(task === undefined ? { home: 'task' as const } : { home: 'task_rule' as const, task }),
  });
  // Without a teaching statement or a named task, a bare call could turn an ordinary errand into a recurring one.
  const isBare = as === undefined && found.task === undefined && found.act === undefined;
  const meant: Placed = isBare ? { ...found, asks: true } : asked(found);
  // "The password for the portal is ...": the vault has it, and the words say nothing that a task or a rule could hold.
  const isOnlyGiven = (x: { start: number; end: number }): boolean => {
    const items = s.items.filter((i) => i.start >= x.start && i.end <= x.end);
    return items.length > 0 && saysNothingElse(s.words.slice(x.start, x.end), items);
  };
  const isOfVault =
    found.act === undefined && found.task === undefined && s.hasUnread !== true && free.every(isOnlyGiven);
  return meant.asks === true && isOfVault ? [] : [meant];
}

/** What stands in the vault already is of the vault, however little the words around it say of that. */
function withKept(s: Said, all: readonly ReadStatement[]): ReadStatement[] {
  const read = all.map((x): ReadStatement =>
    x.home === 'memory' && s.items.some((i) => i.start >= x.start && i.end <= x.end)
      ? { ...x, home: 'vault' }
      : x,
  );
  const more = sentencesIn(s.words)
    .filter((x) => s.items.some((i) => i.start >= x.start && i.end <= x.end))
    .filter((x) => !read.some((y) => y.start < x.end && x.start < y.end))
    .map((x): ReadStatement => ({ ...x, home: 'vault', sure: false }));
  return [...read, ...more].sort((a, b) => a.start - b.start);
}
/** Whether every sentence of a message is one that code takes care of, so that no model has anything left to answer. */
function teachesOnly(said: Said, all: readonly Placed[], todo: readonly Placed[]): boolean {
  const mine = all.filter((s) => s.messageId === said.messageId);
  return sentencesIn(said.words).every((x) => {
    const words = said.words.slice(x.start, x.end);
    if (mine.some((s) => s.gives !== undefined && !todo.includes(s) && s.start < x.end && x.start < s.end))
      return false;
    const of = mine.find(
      (s) =>
        x.end <= s.end &&
        (s.start <= x.start || (s.start < x.end && ADDRESS.test(said.words.slice(x.start, s.start)))),
    );
    if (of === undefined)
      return TALK.test(spokenPlainly(words)) && spokenPlainly(words).split(' ').length <= 4;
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
