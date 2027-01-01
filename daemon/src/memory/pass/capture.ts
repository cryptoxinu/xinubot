import { isClosedSpace } from '../../engine/registry.ts';
import { isUnanswered } from '../../engine/unheard.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { withIsoDays } from '../dates.ts';
import type { Ledger } from '../ledger.ts';
import { withAmount } from '../predicates.ts';
import { isOtherThing } from './matter.ts';
import { CARE_KINDS } from './care.ts';
import { readAgain } from './care-read.ts';
import { carryOut, perform, settleCare } from './care-rows.ts';
import { holdsSecret } from '../secrets.ts';
import type { Stems } from '../retrieve/stems.ts';
import type { Audience, Fact, NewFact, Reader } from '../types.ts';
import {
  type Group,
  NONE_OF_THEM,
  type Pending,
  REPLACE,
  type Result,
  type Said,
  question,
  finish,
  settled,
} from './apply.ts';
import { type AskParts, type PassItem, piecesOf, readTurn } from './ask.ts';
import { type Decision, type Turn, byCode, decide } from './decide.ts';
import { UNANSWERED, overIn } from '../retrieve/unsettled.ts';
import { isAcknowledgement, ownWords, sentencesOf } from './own-words.ts';
import { type Phrase, phrasesIn, saysLittle } from './phrases.ts';
import { whyMoot } from './moot.ts';
import { choicesOf, justKept, near, pointedAt, recalled, shownTo, speaksOf } from './pointed.ts';
import { heard } from '../retrieve/together.ts';
import { type AnswerSink, type CardAnswer, isWithin } from './on-cards.ts';
import { askWhatEnds, settledBy, toSettle } from './settle.ts';
import { asTheOwnerSaid, giveWay, sentencesKept } from './provisional.ts';
import {
  type Message,
  UNREAD,
  dropMarks,
  groupOf,
  lastOfBot,
  markRead,
  promisesOf,
  sessionDue,
  standsAsRead,
} from './turns.ts';

/** What L89a hears of a message: the places of words that say how things are to be done, and none of the words. */
export interface Teaching {
  messageId: string;
  threadId: string;
  space: string;
  bot: string;
  at: number;
  items: { kind: 'rule' | 'procedure' | 'task' | 'standing'; start: number; end: number }[];
  /** Of the second reading: work that was done, and that the owner may want the same way again. */
  isEnd?: true;
}
/** What L38b hears: the owner's own words, the addresses in them and what came with the message. */
export interface OwnerWords {
  messageId: string;
  threadId: string;
  space: string;
  at: number;
  words: string;
  links: string[];
  attachments: string[];
}
export interface Sinks {
  teaching: ((t: Tx, m: Teaching) => void) | null;
  /** The places in a message that have their home elsewhere already: memory keeps nothing of them (R-374). */
  elsewhere: ((r: Reader, messageId: string) => { start: number; end: number }[]) | null;
  ownerWords: ((t: Tx, m: OwnerWords) => void) | null;
  answers: AnswerSink | null;
  /** Promises that were just kept, of the owner or of the bot. */
  promises: ((t: Tx, g: Group, promises: Fact[]) => void) | null;
}

export interface CaptureParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  ledger: Ledger;
  stems: Stems;
  ask: AskParts;
  sinks: Sinks;
  shared: (space: string, predicate: string) => boolean;
  forget: (
    refs: string[],
    reason: string,
    where: { threadId: string; messageId: string },
  ) => Promise<unknown>;
  /** A card is answered and the first step of forgetting is recorded in the same transaction. */
  forgetIn: (t: Tx, ...args: Parameters<CaptureParts['forget']>) => void;
  /** Writes a preference on pages that a bot begins with, as the owner has just wanted. */
  note: (t: Tx, fact: Fact, pages: string[], deviceId: string) => void;
  /** The reason why no model reads, for the health of the module; null when one does. */
  unread: (why: string | null) => void;
  /** Whether the owner named in this message who is to answer it (R-736). */
  isNamed?: (r: Reader, messageId: string, space: string) => boolean;
}

export interface ByHand {
  space: string;
  /** On whose page it was written. */
  bot: string;
  text: string;
  to?: 'bot' | 'all';
  at: number;
  /** What the row names as its source. */
  source: string;
  /** Rows that it may be about. */
  near: Fact[];
  /** The last run of that bot there. Without one no model is asked. */
  run: { id: string; threadId: string } | null;
}

const SHOWN = 24;
/** So often a reading is made anew because its messages changed under it. After that the next one finds them. */
const TRIES = 3;
/** Older messages were there before this part was, or are too long ago to matter now. */
const REDO_MS = 7 * 86_400_000;

/** Reads what the owner said and keeps what matters, once for each message (rules 5 to 9). */
export class Capture {
  readonly #p: CaptureParts;
  /** One after the other, so that the second message about a thing finds the row of the first. */
  #line: Promise<unknown> = Promise.resolve();
  readonly #stop = new AbortController();

  constructor(p: CaptureParts) {
    this.#p = p;
  }
  stop(): void {
    this.#stop.abort();
  }
  /** Resolves when all that was asked for so far is done. */
  async idle(): Promise<void> {
    await this.#line;
  }

  #next<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#line.then(() => {
      this.#stop.signal.throwIfAborted();
      return work();
    });
    this.#line = done.catch(() => undefined);
    return done;
  }

  /** The words of the owner that a run answers and that nobody has read. */
  run(runId: string): Promise<Result[]> {
    return this.#next(() =>
      this.#read('d.message_id IN (SELECT id FROM messages WHERE run_id = ?)', [runId]),
    );
  }
  /** The same while the run waits: what lies in the thread now. */
  waiting(threadId: string, runId: string): Promise<Result[]> {
    return this.#next(() =>
      this.#read(
        `d.thread_id = ? AND (m.run_id IS NULL OR m.run_id IN (SELECT id FROM runs WHERE thread_id = m.thread_id
           AND state IN ('queued', 'running', 'needs_owner')))`,
        [threadId],
        runId,
      ),
    );
  }
  /** Words of the owner, as they typed them in the memory sheet. */
  async message(messageId: string): Promise<Result[]> {
    return this.#next(() => this.#read('d.message_id = ?', [messageId]));
  }

  /**
   * What the owner adds in the memory sheet, read as their own words. The answer writes it, in the caller's transaction.
   * Something is kept in every case, as it stands when nothing better is found in it.
   */
  async byHand(o: ByHand): Promise<(t: Tx) => Result[]> {
    const { store, stems, ledger } = this.#p;
    const words = ownWords([{ type: 'text', text: o.text, inputKind: 'typed' }]);
    if (holdsSecret(words))
      throw new XinuError('invalid_argument', 'memory keeps no password, code or key', { field: 'text' });
    const [first, ...others] = sentencesOf(words);
    if (first === undefined) throw new XinuError('invalid_argument', 'there is nothing to keep');
    const group: Group = {
      ...{ threadId: o.run?.threadId ?? '', bot: o.bot, space: o.space, previousId: null, labels: NONE },
      messages: [{ id: o.source, runId: '', words, at: o.at }],
    };
    const phrases = phrasesIn(words, { answersBot: false });
    // The choice beside the words goes first. "Just between us" in them holds too, also where code alone reads them.
    const to = o.to ?? (phrases.some((p) => p.class === 'only_you') ? 'bot' : undefined);
    const turn: Turn = {
      ...{ ctx: group, words, previous: '', phrases },
      shown: store().readTx((r) => shownTo(r, group, o.near)),
      ...(to === undefined ? {} : { told: to === 'bot' ? ('only_you' as const) : ('everyone' as const) }),
      ...{ today: store().readTx((r) => ledger.today(r)), shared: (p) => this.#p.shared(o.space, p) },
      known: (kind) => store().readTx((r) => ledger.ofKind(r, group, kind)),
    };
    // What it costs is booked on the last run of that bot. No model is shown the rows of a space that is closed.
    const read =
      o.run === null || isClosedSpace(o.space)
        ? { items: null }
        : await this.#ask(group, turn, 'turn', o.run.id);
    const made = decide(
      (read.items ?? []).map((i) => (i.about === 'work' ? { ...i, about: 'person' as const } : i)),
      turn,
    ).decisions.filter((d) => d.do !== 'teach');
    const found = await this.#review(group, turn, made, 'turn', o.run?.id);
    const whole = [first, ...others].map((s): Phrase => ({
      ...{ class: 'fact', sentence: s, about: [s], rest: s.text, said: '' },
    }));
    const asItStands = byCode({ ...turn, phrases: whole }, (s) => stems.predicates(s));
    return (t) => {
      const kept = carryOut(t, ledger, group, found).results;
      return kept.length > 0 ? kept : carryOut(t, ledger, group, asItStands).results;
    };
  }

  /** What a stop left, however long it was: messages whose run has ended and that nobody has read. */
  async redo(): Promise<void> {
    const runs = this.#p.store().tx((t) => {
      dropMarks(t, this.#p.clock.now() - REDO_MS);
      return t
        .prepare(
          `SELECT DISTINCT m.run_id AS id FROM memory_due d CROSS JOIN messages m ON m.id = d.message_id
             JOIN runs r ON r.id = m.run_id AND r.ended_at IS NOT NULL WHERE d.read = 0 ORDER BY m.n`,
        )
        .all();
    });
    for (const { id } of runs) await this.run(String(id));
  }

  /**
   * What nobody has read, in one part for each day on which it was said, as "tomorrow" hangs on it. In a closed space
   * something may stand that the owner had removed: all of it waits there until the space is open. What is for one model
   * alone waits for its answer, also while no run has taken it.
   */
  #unreadOf(where: string, args: string[], runId = ''): { group: Group; messages: Message[] }[] {
    const { store, ledger } = this.#p;
    return store().readTx((r) => {
      const rows = r
        .prepare(`${UNREAD} AND ${where} ORDER BY m.n`)
        .all(args)
        .filter((m) => !isClosedSpace(String(m['space'])) && !this.#isForOneElse(r, m));
      const days = Map.groupBy(rows, (m) => ledger.dayOf(r, Number(m['created_at'])));
      return [...days.values()].flatMap((of) => groupOf(r, of, runId) ?? []);
    });
  }

  #isForOneElse(r: Reader, m: Record<string, unknown>): boolean {
    const id = String(m['id']);
    return this.#p.isNamed?.(r, id, String(m['space'])) === true && isUnanswered(r, id);
  }

  async #read(where: string, args: string[], runId = ''): Promise<Result[]> {
    const results: Result[] = [];
    let parts = this.#unreadOf(where, args, runId);
    for (let tries = 0; parts.length > 0 && tries < TRIES; tries++) {
      const changed: string[] = [];
      for (const part of parts) {
        const kept = await this.#readOne(part);
        if (kept === null) changed.push(...part.messages.map((m) => m.id));
        else results.push(...kept);
      }
      // What is still there of them is read as it is now.
      const left = 'd.message_id IN (SELECT value FROM json_each(?))';
      parts = changed.length === 0 ? [] : this.#unreadOf(left, [JSON.stringify(changed)], runId);
    }
    return results;
  }
  /** Null when what was read has changed meanwhile: nothing of it is written, and what is left stays due. */
  async #readOne({ group, messages }: { group: Group; messages: Message[] }): Promise<Result[] | null> {
    const { store, ledger, stems } = this.#p;
    const turn = store().readTx((r) => this.#turn(r, group));
    const nothing = isAcknowledgement(turn.words) || turn.words.trim() === '';
    const onCards = nothing ? [] : this.#onCards(group);
    const read = nothing
      ? { items: [], everyday: new Set<string>() }
      : await this.#ask(group, { ...turn, onCards }, 'turn');
    const { decisions: made, dropped } =
      read.items !== null
        ? decide(read.items, turn)
        : { decisions: byCode(turn, (s) => stems.predicates(s)), dropped: 0 };
    const decisions = await this.#review(group, turn, made, 'turn');
    const results = store().tx((t) => {
      // Another start, or the turn that was held, may have been faster, and the owner may have had it removed.
      if (!standsAsRead(t, 'first', group, turn.previous)) return null;
      if (read.items !== null) this.#p.sinks.answers?.read(t, onCards, read.everyday);
      const mine = decisions.filter(
        (d) => (d.do !== 'keep' && d.do !== 'care') || !this.#isElsewhere(t, group, d),
      );
      const steered = decisions.some((d) => d.do === 'forget' || d.do === 'audience');
      const done = carryOut(t, ledger, group, mine);
      for (const m of messages) {
        const kept = done.results.filter((x) => x.messageId === m.id);
        ledger.audit(t, {
          ...{ op: 'capture', target: m.id, origin: 'system', runId: m.runId },
          after: JSON.stringify({
            by: read.items === null ? 'code' : 'model',
            ...{ refs: kept.map((x) => x.id), dropped: dropped + done.dropped },
          }),
        });
        // What code kept as it stands is read again at the end of the session, when a model may answer (rule 8).
        markRead(t, m, read.items !== null && (kept.length > 0 || steered));
        this.#tell(t, group, m, kept);
        this.#hand(t, group, m, decisions, turn.phrases);
      }
      this.#promised(t, group, done.results);
      return done.results;
    });
    if (results === null) return null;
    await this.#steer(group, turn.phrases, read.items === null ? null : decisions, results);
    return results;
  }

  /** What they answered on cards of this talk in their own words, and nobody has read yet. */
  #onCards(g: Group): CardAnswer[] {
    const due = this.#p.store().readTx((r) => this.#p.sinks.answers?.due(r, g.threadId) ?? []);
    return due.filter((a) => isWithin(a.labels, g.labels));
  }

  async #ask(
    g: Group,
    turn: Turn & { heard?: string; onCards?: readonly CardAnswer[] },
    what: 'turn' | 'session',
    runId = g.messages.at(-1)?.runId ?? '',
  ): ReturnType<typeof readTurn> {
    const last = g.messages.at(-1);
    const items: PassItem[] = [];
    let everyday: ReadonlySet<string> = new Set();
    // Long words go in several requests, so that nothing counts as read that no model was sent.
    for (const [n, words] of piecesOf(turn.heard ?? turn.words).entries()) {
      const read = await readTurn(
        this.#p.ask,
        {
          ...{ runId, key: `${what}:${last?.id ?? ''}${n === 0 ? '' : `:${n}`}`, labels: g.labels },
          ...{ bot: g.bot, space: g.space, threadId: g.threadId, today: turn.today },
          ...{ previous: n === 0 ? turn.previous : '', words, shown: turn.shown },
          isEnd: what === 'session',
          ...(n === 0 && turn.onCards !== undefined ? { onCards: turn.onCards } : {}),
        },
        this.#stop.signal,
      ).catch((e: unknown): { items: null; why: string } => {
        this.#p.log().error('memory.pass', e, { thread: g.threadId });
        return { items: null, why: 'failed' };
      });
      // The daemon stops: the next start reads it, and with a model.
      this.#stop.signal.throwIfAborted();
      this.#p.unread(read.items === null ? read.why : null);
      if (read.items === null) return read;
      items.push(...read.items);
      if (n === 0) everyday = read.everyday;
    }
    return { items, everyday };
  }

  /**
   * Whether the owner's words end the rows that something new was said of. No answer, and an error, leave both sides. The
   * model is shown those words and the rows, and nothing of what else was read in the talk.
   */
  async #review(
    g: Group,
    turn: Turn & { heard?: string },
    decisions: Decision[],
    what: 'turn' | 'session',
    runId = g.messages.at(-1)?.runId ?? '',
  ): Promise<Decision[]> {
    const [settled, second] = await Promise.all([
      this.#settle(g, turn, decisions, what, runId),
      this.#second(g, decisions, what, runId),
    ]);
    return settled.map((d) => {
      if (d.do !== 'care') return d;
      const read = second.get(d.from?.message ?? g.messages.at(-1)?.id ?? '');
      return read === undefined ? d : { ...d, second: read };
    });
  }

  /** Read each message once in isolation. The first model's guesses never enter this request. */
  async #second(g: Group, decisions: readonly Decision[], what: string, runId: string) {
    const { store, ledger } = this.#p;
    const ids = new Set(
      decisions.flatMap((d) => (d.do === 'care' ? [d.from?.message ?? g.messages.at(-1)?.id] : [])),
    );
    const results = new Map<string, NonNullable<Extract<Decision, { do: 'care' }>['second']>>();
    for (const m of g.messages) {
      if (!ids.has(m.id)) continue;
      const { previous, shown } = store().readTx((r) => ({
        previous: m.runId === '' ? '' : (lastOfBot(r, g.threadId, m.id)?.text ?? '').slice(-2000),
        shown: shownTo(
          r,
          g,
          CARE_KINDS.flatMap((kind) => ledger.ofKind(r, g, kind)),
        )
          .filter((f) => f.source !== m.id)
          .slice(0, SHOWN),
      }));
      const parts = piecesOf(m.words);
      const said =
        parts.length !== 1
          ? null
          : await readAgain(
              this.#p.ask,
              {
                runId,
                key: `care:${what}:${m.id}`,
                labels: g.labels,
                bot: g.bot,
                space: g.space,
                threadId: g.threadId,
                previous,
                shown,
                words: m.words,
              },
              this.#stop.signal,
            ).catch((e: unknown) => {
              this.#p.log().error('memory.care', e, { thread: g.threadId });
              return null;
            });
      this.#stop.signal.throwIfAborted();
      results.set(m.id, { said, previous });
    }
    return results;
  }

  async #settle(
    g: Group,
    turn: Turn & { heard?: string },
    decisions: Decision[],
    what: 'turn' | 'session',
    runId = g.messages.at(-1)?.runId ?? '',
  ): Promise<Decision[]> {
    const { store, ledger } = this.#p;
    const rows = toSettle(decisions, turn.shown);
    if (rows.length === 0) return decisions;
    const notes = store().readTx((r) =>
      rows.map((row) => ({
        ...{ row, day: ledger.dayOf(r, ledger.saidAt(r, row)) },
        words: heard(r, { ctx: g }, row),
      })),
    );
    const verdicts = await askWhatEnds(
      this.#p.ask,
      {
        ...{ runId, key: `over:${what}:${g.messages.at(-1)?.id ?? ''}`, labels: g.labels, notes },
        ...{ bot: g.bot, space: g.space, threadId: g.threadId, today: turn.today },
        words: turn.heard ?? turn.words,
      },
      this.#stop.signal,
    ).catch((e: unknown) => {
      this.#p.log().error('memory.settle', e, { thread: g.threadId });
      return null;
    });
    this.#stop.signal.throwIfAborted();
    return verdicts === null ? decisions : settledBy(decisions, verdicts, turn);
  }

  #turn(r: Reader, g: Group): Turn & { heard?: string } {
    const { ledger } = this.#p;
    const words = g.messages.map((m) => m.words).join('\n');
    const first = g.messages[0];
    const previous = first === undefined ? null : lastOfBot(r, g.threadId, first.id);
    const days = g.messages.map((m) => ledger.dayOf(r, m.at));
    const today = days.at(-1) ?? ledger.today(r);
    const parts = g.messages.map((m, i) => {
      const start = offsetOf(g, m);
      return { id: m.id, start, end: start + m.words.length, day: days[i] ?? today };
    });
    // A row ends only when the reading names it, so it is shown what the owner's words touch. What code kept of these
    // same words is no news to them.
    const shown = shownTo(r, g, [
      ...justKept(r, g.threadId, first?.id ?? null, 2, ledger),
      ...near(r, g, words, this.#p.stems),
      ...recalled(r, ledger, g.threadId, 2),
    ]);
    return {
      ctx: g,
      words,
      previous: previous?.text ?? '',
      phrases: phrasesIn(words, { answersBot: previous !== null }),
      shown: shown.filter((f) => !parts.some((p) => p.id === f.source)).slice(0, SHOWN),
      ...{ today, parts, shared: (predicate) => this.#p.shared(g.space, predicate) },
      known: (kind) => this.#p.store().readTx((x) => ledger.ofKind(x, g, kind)),
      ...(new Set(days).size < 2
        ? {}
        : {
            dated: g.messages.map((m, i) => withIsoDays(m.words, days[i] ?? today)).join('\n'),
            heard: g.messages.map((m, i) => `(said on ${days[i] ?? today})\n${m.words}`).join('\n'),
          }),
    };
  }

  /** Whether what was found stands in words that another part has taken. The same words elsewhere are no such ones. */
  #isElsewhere(r: Reader, g: Group, { from }: Decision): boolean {
    const m = g.messages.find((x) => x.id === from?.message);
    const place = from?.place ?? null;
    const { elsewhere } = this.#p.sinks;
    if (elsewhere === null || m === undefined || place === null) return false;
    const start = offsetOf(g, m);
    return elsewhere(r, m.id).some((x) => start + x.start <= place.start && place.end <= start + x.end);
  }

  #tell(t: Tx, g: Group, m: Said, results: readonly Result[]): void {
    const refs = results.filter((x) => x.status === 'saved' || x.status === 'closed').map((x) => x.id);
    if (refs.length === 0) return;
    t.append({
      ...{ type: 'memory.kept', threadId: g.threadId },
      payload: { threadId: g.threadId, messageId: m.id, refs },
    });
  }
  #hand(t: Tx, g: Group, m: Message, decisions: readonly Decision[], phrases: readonly Phrase[]): void {
    const { sinks } = this.#p;
    const start = offsetOf(g, m);
    const inside = (at: { start: number; end: number }): boolean =>
      at.start >= start && at.end <= start + m.words.length;
    const items = [
      ...decisions.flatMap((d) => (d.do === 'teach' ? [d] : [])),
      ...phrases.flatMap(({ class: kind, sentence: { start: from, end } }) =>
        kind === 'task' || kind === 'standing' ? [{ kind, start: from, end }] : [],
      ),
    ]
      .filter(inside)
      .map((i) => ({ kind: i.kind, start: i.start - start, end: i.end - start }));
    const about = { messageId: m.id, threadId: g.threadId, space: g.space, at: m.at };
    if (items.length > 0) sinks.teaching?.(t, { ...about, bot: g.bot, items });
    const aside = phrasesIn(m.words, { answersBot: false }).some((p) => p.class === 'only_you');
    if (sinks.ownerWords === null || aside || m.words.trim() === '') return;
    sinks.ownerWords(t, {
      ...{ ...about, words: m.words },
      links: [...new Set(m.words.match(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/giu) ?? [])],
      attachments: m.blocks.flatMap((b) => (b.type === 'attachment' ? [b.blob] : [])),
    });
  }

  /** Of a talk that is over: words that asked for work which may come again. Whoever keeps tasks decides on it. */
  #doneIn(t: Tx, g: Group, m: Said, decisions: readonly Decision[]): void {
    const from = offsetOf(g, m);
    const items = decisions.flatMap((d) =>
      d.do === 'teach' && d.kind === 'procedure' && d.start >= from && d.end <= from + m.words.length
        ? [{ kind: d.kind, start: d.start - from, end: d.end - from }]
        : [],
    );
    if (items.length === 0) return;
    const { threadId, space, bot } = g;
    this.#p.sinks.teaching?.(t, { messageId: m.id, threadId, space, bot, at: m.at, items, isEnd: true });
  }

  #promised(t: Tx, g: Group, results: readonly Result[]): void {
    const { sinks, ledger } = this.#p;
    if (sinks.promises === null) return;
    const kept = results
      .filter((x) => x.status === 'saved')
      .flatMap((x) => ledger.read(t, x.id) ?? [])
      .filter((f) => f.kind === 'promise' && f.open === true);
    if (kept.length > 0) sinks.promises(t, g, kept);
  }

  /**
   * "Only you", "tell everyone" and "forget that", when they are about something said before. The reading has agreed to
   * each. When nothing read it (`decided` null), the words alone do no more than ask, except to keep a thing with one bot.
   */
  async #steer(
    g: Group,
    phrases: readonly Phrase[],
    decided: readonly Decision[] | null,
    results: readonly Result[],
  ): Promise<void> {
    const { store, ledger, stems } = this.#p;
    const last = g.messages.at(-1);
    if (last === undefined) return;
    const find = (d: { ref: string | null; words: string }): Fact[] =>
      store().readTx((r) => {
        const row = d.ref === null ? null : ledger.read(r, d.ref);
        return row === null
          ? pointedAt(r, ledger, { threadId: g.threadId, before: last.id, rest: d.words })
          : [row].filter((f) => f.validTo === null);
      });
    const saying = (name: Phrase['class']): { ref: null; words: string }[] =>
      phrases.filter((p) => p.class === name).map((p) => ({ ref: null, words: p.rest }));
    const agreed = (decided ?? []).flatMap((d) => (d.do === 'audience' ? [d] : []));
    // A row kept from this message has who knows it from the start.
    // "Just between us" alone is said of the whole message before it.
    const before = isAsideAlone(last.words, phrases)
      ? store().readTx((r) => justKept(r, g.threadId, last.id, 1, ledger, last.at - ASIDE_MS))
      : [];
    if (before.length > 0)
      store().tx((t) => {
        for (const f of before)
          if (f.scope.startsWith('space:') || f.scope === 'owner')
            this.#told(t, f.id, { to: 'bot', bot: g.bot }, { space: g.space, ...last });
      });
    const alone =
      results.length > 0 || agreed.length > 0 || before.length > 0
        ? []
        : [
            ...saying('only_you').map((s) => ({ ...s, word: 'only_you' as const })),
            ...(decided === null ? saying('everyone').map((s) => ({ ...s, word: 'everyone' as const })) : []),
          ];
    for (const d of before.length > 0 ? [] : [...agreed, ...alone]) {
      const to = d.word === 'only_you' ? { to: 'bot' as const, bot: g.bot } : { to: 'all' as const };
      const rows = find(d).filter(
        (f) => f.scope.startsWith('space:') || (f.scope === 'owner' && to.to === 'bot'),
      );
      const sure = rows.length === 1 && (decided !== null || to.to === 'bot');
      store().tx((t) => {
        if (sure) this.#told(t, rows[0]?.id ?? '', to, { space: g.space, ...last });
        else if (rows.length > 0)
          this.#which(t, g, 'Which of these do you mean?', rows, (options) => ({
            ...{ do: 'audience', options, to, messageId: last.id },
          }));
      });
    }
    const refs = new Set<string>();
    const asked =
      decided?.flatMap((x) => (x.do === 'forget' ? [x] : [])) ??
      saying('forget').map((s) => ({ ...s, sure: false }));
    for (const d of asked) {
      const near = find(d);
      // What was not just said or shown can be far back: then the owner sees what is found, and says.
      const rows = near.length > 0 ? near : store().readTx((r) => speaksOf(r, g, d.words, stems));
      if (rows.length === 1 && d.sure && near.length > 0) refs.add(rows[0]?.id ?? '');
      else if (rows.length > 0)
        store().tx((t) =>
          this.#which(t, g, 'Which of these should I forget?', rows, (options) => ({
            ...{ do: 'forget', options, messageId: last.id },
          })),
        );
    }
    if (refs.size > 0) await this.#p.forget([...refs], SAID_SO, { threadId: g.threadId, messageId: last.id });
  }
  #told(t: Tx, ref: string, to: Audience, m: { space: string; id: string; at: number }): void {
    const { ledger } = this.#p;
    const f = ledger.read(t, ref);
    if (f?.scope === 'owner' && f.validTo === null && to.to === 'bot')
      ledger.narrow(t, f, { bot: to.bot, space: m.space }, m);
    else ledger.audience(t, [ref], to, 'owner', m.id);
  }
  #which(
    t: Tx,
    g: Group,
    prompt: string,
    rows: readonly Fact[],
    pending: (options: Record<string, string>) => Pending,
  ): void {
    const options = choicesOf(rows.slice(0, 6), g.bot);
    question(t, this.#p.ledger, g, prompt, [...Object.keys(options), NONE_OF_THEM], pending(options));
  }

  /** The owner has answered one of the cards of this part. */
  async answered(cardId: string): Promise<void> {
    const { store, ledger } = this.#p;
    await Promise.try(() =>
      store().tx((t): void => {
        const card = t
          .prepare(
            // That of a device in question waits like what it writes (R-541).
            `SELECT body, thread_id, resolved_by FROM cards c WHERE id = ? AND state = 'resolved'
             AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = c.resolved_by AND d.is_owners = 0)`,
          )
          .get([cardId]);
        const asked = t
          .prepare(`SELECT after FROM memory_audit a WHERE ${UNANSWERED} AND target = ?`)
          .get([cardId]);
        if (card === undefined || asked === undefined) return;
        const threadId = String(card['thread_id']);
        const thread = t.prepare('SELECT bot, space FROM threads WHERE id = ?').get([threadId]);
        const g = { threadId, bot: String(thread?.['bot']) };
        const { answer = '' } = JSON.parse(String(card['body'])) as { answer?: string };
        const p = JSON.parse(String(asked['after'])) as Pending;
        // It writes what was said there, which may be among what was removed. It stays unanswered until the space is open.
        if (p.do !== 'forget' && isClosedSpace(String(thread?.['space']))) return;
        const isMoot = whyMoot(t, cardId, answer) !== null;
        ledger.audit(t, { op: 'answered', target: cardId, origin: 'owner' });
        // The owner has read why with their answer (`gateway/asked.ts`).
        if (isMoot) return;
        if (p.do === 'replace') {
          if (answer !== REPLACE) return;
          const kept = ledger.write(t, p.fact);
          t.append({
            ...{ type: 'memory.kept', threadId },
            payload: { threadId, messageId: p.messageId, refs: [kept.id] },
          });
          return;
        }
        if (p.do === 'sheet') {
          const fact = ledger.read(t, p.ref);
          const pages = p.options[answer] ?? [];
          if (fact !== null && fact.validTo === null && !ledger.isHidden(t, fact.id) && pages.length > 0)
            this.#p.note(t, fact, pages, String(card['resolved_by']));
          return;
        }
        if (p.do === 'care') {
          const chosen = Object.hasOwn(p.options, answer) ? p.options[answer] : undefined;
          if (chosen === undefined) {
            for (const id of overIn(p)) ledger.untie(t, id, p.beside);
            return;
          }
          const m = { id: p.messageId, runId: '', at: this.#p.clock.now() };
          const refs = chosen.map((a) => {
            const id = perform(t, ledger, g, a, m, true);
            if (id === null) throw new XinuError('conflict', 'What I know has changed since.');
            return id;
          });
          settleCare(t, ledger, threadId, p, chosen, refs);
          t.append({ type: 'memory.kept', threadId, payload: { threadId, messageId: p.messageId, refs } });
          return;
        }
        if (p.do === 'over') {
          const at = this.#p.clock.now();
          for (const id of p.options[answer] ?? []) {
            const row = ledger.read(t, id);
            if (row?.validTo !== null) continue;
            settled(t, ledger, g, row, finish(t, ledger, row, { id: p.messageId, runId: '', at }));
          }
          return;
        }
        const ref = p.options[answer];
        if (p.do === 'amend') {
          const [row, beside] = [ref === undefined ? null : ledger.read(t, ref), ledger.read(t, p.beside)];
          // The owner keeps both.
          if (ref === undefined) for (const id of Object.values(p.options)) ledger.untie(t, id, p.beside);
          if (row === null || beside === null) return;
          // Another thing in the place of the first: it has a row already, and the first is over.
          if (
            answer === p.over ||
            withAmount(row.value, p.fact.value) === null ||
            isOtherThing(p.fact, row)
          ) {
            ledger.end(t, row.id, beside.id);
            ledger.tie(t, row.id, beside.id);
            if (ledger.read(t, row.id)?.supersededBy === beside.id) settled(t, ledger, g, row, beside.id);
            return;
          }
          const kept = ledger.write(t, { ...amended(row, p.fact), instead: row.id });
          ledger.tie(t, row.id, kept.id);
          // What stands beside it may say just that already.
          ledger.end(t, beside.id, kept.id);
          // One about somebody else is not replaced by it, and over all the same.
          if (beside.id !== kept.id && ledger.read(t, beside.id)?.validTo === null)
            finish(t, ledger, beside, { id: p.messageId, runId: '', at: this.#p.clock.now() });
          if (ledger.read(t, row.id)?.supersededBy === kept.id) settled(t, ledger, g, row, kept.id);
          t.append({
            ...{ type: 'memory.kept', threadId },
            payload: { threadId, messageId: p.messageId, refs: [kept.id] },
          });
          return;
        }
        if (ref === undefined) return;
        const messageId = p.messageId;
        if (p.do === 'forget') return this.#p.forgetIn(t, [ref], SAID_SO, { threadId, messageId });
        this.#told(t, ref, p.to, {
          space: String(thread?.['space']),
          id: p.messageId,
          at: this.#p.clock.now(),
        });
      }),
    );
  }
  /** Answers that came while nobody listened. */
  async redoAnswers(): Promise<void> {
    const cards = this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT a.target AS id FROM memory_audit a JOIN cards c ON c.id = a.target AND c.state = 'resolved'
           WHERE ${UNANSWERED}`,
        )
        .all(),
    );
    for (const c of cards) await this.answered(String(c['id']));
  }

  // -- The second reading (rule 20)

  /**
   * Reads once more, together, what the owner said in a session that is over or has been still for a while and that no
   * row names, as much at a time as one request holds, until none is left. No model is asked when there is nothing of
   * that kind.
   */
  session(threadId: string): Promise<Result[]> {
    return this.#next(async () => {
      const { store, clock } = this.#p;
      const results: Result[] = [];
      for (let tries = 0; tries < TRIES;) {
        const due = store().readTx((r) => sessionDue(r, threadId, clock.now()));
        if (due === null || isClosedSpace(due.group.space)) break;
        const read = await this.#again(due);
        // What code could keep without a model, it has kept after the turn. The rest stays due.
        if (read === 'no_model') break;
        if (read === 'changed') tries++;
        else results.push(...read);
      }
      return results;
    });
  }
  async #again({
    group,
    key,
    ids,
    to,
    said,
  }: NonNullable<ReturnType<typeof sessionDue>>): Promise<Result[] | 'no_model' | 'changed'> {
    const { store, ledger } = this.#p;
    const turn = store().readTx((r) => this.#turn(r, group));
    const onCards = this.#onCards(group);
    const read = await this.#ask(group, { ...turn, onCards, previous: promisesOf(said) }, 'session');
    if (read.items === null) return 'no_model';
    const { decisions: made, dropped } = decide(read.items, { ...turn, previous: said });
    const decisions = await this.#review(group, turn, made, 'session');
    return store().tx((t) => {
      if (!standsAsRead(t, 'second', group, said)) return 'changed';
      this.#p.sinks.answers?.read(t, onCards, read.everyday);
      const kept = sentencesKept(t, ledger, turn);
      const mine = decisions.filter(
        (d) => (d.do !== 'keep' && d.do !== 'care') || !this.#isElsewhere(t, group, d),
      );
      const done = carryOut(t, ledger, group, asTheOwnerSaid(mine, kept, group.space));
      giveWay(t, ledger, turn, kept, done.placed);
      t.prepare(
        'DELETE FROM memory_due WHERE read = 1 AND message_id IN (SELECT value FROM json_each(?))',
      ).run([JSON.stringify(ids)]);
      const after = { to, refs: done.results.map((x) => x.id), dropped: dropped + done.dropped };
      ledger.audit(t, { op: 'digest', target: key, after: JSON.stringify(after), origin: 'system' });
      for (const m of group.messages)
        this.#tell(
          t,
          group,
          m,
          done.results.filter((x) => x.messageId === m.id),
        );
      for (const m of group.messages) this.#doneIn(t, group, m, decisions);
      this.#promised(t, group, done.results);
      return done.results;
    });
  }
  /** Threads with words that nobody has read twice. */
  unfinished(): string[] {
    return this.#p.store().readTx((r) =>
      r
        .prepare('SELECT DISTINCT thread_id AS id FROM memory_due WHERE read = 1')
        .all()
        .map((x) => String(x['id'])),
    );
  }
}

const ASIDE_MS = 10 * 60_000;
const isAsideAlone = (words: string, phrases: readonly Phrase[]): boolean =>
  sentencesOf(words).length === 1 && phrases.some((p) => p.class === 'only_you' && saysLittle(p.rest));

const SAID_SO = 'the owner said so';

const amended = (row: Fact, f: NewFact): NewFact => ({
  ...f,
  ...{ kind: row.kind, scope: row.scope, space: row.space, subject: row.subject, predicate: row.predicate },
  ...{ value: withAmount(row.value, f.value) ?? f.value, sensitive: row.sensitive },
  ...(row.due === null ? {} : { due: row.due }),
  knownTo: row.scope.startsWith('space:') ? f.knownTo : null,
});

/** Where the words of a message begin among those of its group. */
const offsetOf = (g: Group, m: Said): number =>
  g.messages
    .slice(
      0,
      g.messages.findIndex((x) => x.id === m.id),
    )
    .reduce((n, x) => n + x.words.length + 1, 0);
