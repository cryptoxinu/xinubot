import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { dayIn } from '../dates.ts';
import type { Ledger } from '../ledger.ts';
import type { Stems } from '../retrieve/stems.ts';
import type { Audience, Fact, Reader } from '../types.ts';
import { type Group, type Pending, REPLACE, type Result, type Said, apply, question } from './apply.ts';
import { type AskParts, readTurn } from './ask.ts';
import { type Decision, type Turn, byCode, decide, wordIn } from './decide.ts';
import { isAcknowledgement, ownWords, sentencesOf } from './own-words.ts';
import { type Phrase, phrasesIn } from './phrases.ts';
import { AGAIN, type Message, UNREAD, groupOf, lastOfBot, promisesOf, sessionDue } from './turns.ts';
import { justKept, namesOf, pointedAt, recalled } from './pointed.ts';

/** What L89a hears of a message: the places of words that say how things are to be done, and none of the words. */
export interface Teaching {
  messageId: string;
  threadId: string;
  space: string;
  bot: string;
  at: number;
  items: { kind: 'rule' | 'procedure' | 'task' | 'standing'; start: number; end: number }[];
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
  ownerWords: ((t: Tx, m: OwnerWords) => void) | null;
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
  forget: (refs: string[], reason: string, threadId: string) => Promise<unknown>;
  /** The reason why no model reads, for the health of the module; null when one does. */
  unread: (why: string | null) => void;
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

const SHOWN = 15;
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
    return this.#next(() => this.#read(this.#unreadOf('m.run_id = ?', [runId])));
  }
  /** The same while the run waits: what lies in the thread now. */
  waiting(threadId: string, runId: string): Promise<Result[]> {
    return this.#next(() =>
      this.#read(
        this.#unreadOf(
          `m.thread_id = ? AND (m.run_id IS NULL OR m.run_id IN (SELECT id FROM runs WHERE thread_id = m.thread_id
             AND state IN ('queued', 'running', 'needs_owner')))`,
          [threadId],
          runId,
        ),
      ),
    );
  }
  /** Words of the owner, as they typed them in the memory sheet. */
  async message(messageId: string): Promise<Result[]> {
    return this.#next(() => this.#read(this.#unreadOf('m.id = ?', [messageId])));
  }

  /**
   * What the owner adds in the memory sheet, read as their own words. The answer writes it, in the caller's transaction.
   * Something is kept in every case, as it stands when nothing better is found in it.
   */
  async byHand(o: ByHand): Promise<(t: Tx) => Result[]> {
    const { store, stems, ledger } = this.#p;
    const words = ownWords([{ type: 'text', text: o.text, inputKind: 'typed' }]);
    const [first, ...others] = sentencesOf(words);
    if (first === undefined) throw new XinuError('invalid_argument', 'there is nothing to keep');
    const told: Phrase[] =
      o.to === undefined
        ? []
        : [{ class: o.to === 'bot' ? 'only_you' : 'everyone', sentence: first, rest: first.text }];
    const group: Group = {
      ...{ threadId: o.run?.threadId ?? '', bot: o.bot, space: o.space, previousId: null, labels: NONE },
      messages: [{ id: o.source, runId: '', words, at: o.at }],
    };
    const turn: Turn = {
      ...{ ctx: group, words, previous: '', shown: o.near },
      phrases: [...phrasesIn(words, { answersBot: false }), ...told],
      ...{ today: store().readTx((r) => ledger.today(r)), shared: (p) => this.#p.shared(o.space, p) },
    };
    // What it costs is booked on the last run of that bot.
    const read = o.run === null ? { items: null } : await this.#ask(group, turn, 'turn', o.run.id);
    const found = decide(
      (read.items ?? []).map((i) => (i.about === 'work' ? { ...i, about: 'person' as const } : i)),
      turn,
    ).decisions.filter((d) => d.do !== 'teach');
    const whole: Phrase[] = [first, ...others].map((s) => ({ class: 'fact', sentence: s, rest: s.text }));
    const asItStands = byCode({ ...turn, phrases: [...whole, ...told] }, (s) => stems.predicates(s));
    return (t) => {
      const kept = apply(t, ledger, group, found).results;
      return kept.length > 0 ? kept : apply(t, ledger, group, asItStands).results;
    };
  }

  /** What a stop left: messages whose run has ended and that nobody has read. */
  async redo(): Promise<void> {
    const runs = this.#p
      .store()
      .readTx((r) =>
        r
          .prepare(
            `SELECT DISTINCT m.run_id AS id FROM messages m JOIN runs r ON r.id = m.run_id AND r.ended_at IS NOT NULL
             WHERE m.role = 'owner' AND m.created_at > ? AND ${UNREAD} ORDER BY m.n`,
          )
          .all([this.#p.clock.now() - REDO_MS]),
      )
      .map((x) => String(x['id']));
    for (const id of runs) await this.run(id);
  }

  #unreadOf(where: string, args: string[], runId = ''): { group: Group; messages: Message[] } | null {
    return this.#p.store().readTx((r) => {
      const rows = r
        .prepare(
          `SELECT m.id, m.thread_id, m.run_id, m.blocks, m.created_at, t.bot, t.space, t.labels FROM messages m
             JOIN threads t ON t.id = m.thread_id
           WHERE m.role = 'owner' AND t.private_to IS NULL AND ${where} AND ${UNREAD} ORDER BY m.n`,
        )
        .all(args);
      return groupOf(r, rows, runId);
    });
  }

  async #read(of: { group: Group; messages: Message[] } | null): Promise<Result[]> {
    if (of === null) return [];
    const { group, messages } = of;
    const { store, ledger, stems } = this.#p;
    const turn = store().readTx((r) => this.#turn(r, group));
    const nothing = isAcknowledgement(turn.words);
    // What is to be forgotten is not read as news.
    const words = turn.phrases
      .filter((p) => p.class === 'forget')
      .reduce((s, { sentence: { start, end } }) => blank(s, start, end), turn.words);
    const read =
      nothing || words.trim() === '' ? { items: [] } : await this.#ask(group, { ...turn, words }, 'turn');
    const { decisions, dropped } =
      read.items !== null
        ? decide(read.items, { ...turn, words })
        : { decisions: byCode({ ...turn, words }, (s) => stems.predicates(s)), dropped: 0 };
    const results = store().tx((t) => {
      // Another start, or the turn that was held, may have been faster.
      const there = messages.filter((m) => isUnread(t, m.id));
      if (there.length < messages.length) return [];
      const done = apply(t, ledger, group, decisions);
      for (const m of messages) {
        const mine = done.results.filter((x) => x.messageId === m.id);
        ledger.audit(t, {
          ...{ op: 'capture', target: m.id, origin: 'system', runId: m.runId },
          after: JSON.stringify({
            by: read.items === null ? 'code' : 'model',
            ...{ refs: mine.map((x) => x.id), dropped: dropped + done.dropped },
          }),
        });
        this.#tell(t, group, m, mine);
        this.#hand(t, group, m, decisions, turn.phrases);
      }
      this.#promised(t, group, done.results);
      return done.results;
    });
    await this.#steer(group, turn.phrases, results);
    return results;
  }

  async #ask(
    g: Group,
    turn: Turn,
    what: 'turn' | 'session',
    runId = g.messages.at(-1)?.runId ?? '',
  ): ReturnType<typeof readTurn> {
    const last = g.messages.at(-1);
    const read = await readTurn(
      this.#p.ask,
      {
        ...{ runId, key: `${what}:${last?.id ?? ''}`, labels: g.labels },
        ...{ bot: g.bot, space: g.space, threadId: g.threadId, today: turn.today },
        ...{ previous: turn.previous, words: turn.words, shown: turn.shown },
      },
      this.#stop.signal,
    ).catch((e: unknown): { items: null; why: string } => {
      this.#p.log().error('memory.pass', e, { thread: g.threadId });
      return { items: null, why: 'failed' };
    });
    // The daemon stops: the next start reads it, and with a model.
    this.#stop.signal.throwIfAborted();
    this.#p.unread(read.items === null ? read.why : null);
    return read;
  }

  #turn(r: Reader, g: Group): Turn {
    const { ledger } = this.#p;
    const words = g.messages.map((m) => m.words).join('\n');
    const first = g.messages[0];
    const previous = first === undefined ? null : lastOfBot(r, g.threadId, first.at);
    const at = first?.at ?? this.#p.clock.now();
    const shown = [...recalled(r, ledger, g.threadId, 2), ...justKept(r, g.threadId, at, 2, ledger)];
    return {
      ctx: g,
      words,
      previous: previous?.text ?? '',
      phrases: phrasesIn(words, { answersBot: previous !== null }),
      shown: [...new Map(shown.map((f) => [f.id, f])).values()].slice(0, SHOWN),
      today: dayIn(at, ownerZone(r)),
      shared: (predicate) => this.#p.shared(g.space, predicate),
    };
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

  #promised(t: Tx, g: Group, results: readonly Result[]): void {
    const { sinks, ledger } = this.#p;
    if (sinks.promises === null) return;
    const kept = results
      .filter((x) => x.status === 'saved')
      .flatMap((x) => ledger.read(t, x.id) ?? [])
      .filter((f) => f.kind === 'promise' && f.open === true);
    if (kept.length > 0) sinks.promises(t, g, kept);
  }

  /** "Only you", "tell everyone" and "forget that", when they are about something said before. */
  async #steer(g: Group, phrases: readonly Phrase[], results: readonly Result[]): Promise<void> {
    const { store, ledger } = this.#p;
    const last = g.messages.at(-1);
    if (last === undefined) return;
    const find = (p: Phrase): Fact[] =>
      store().readTx((r) => pointedAt(r, ledger, { threadId: g.threadId, at: last.at, rest: p.rest }));
    const word = wordIn(phrases);
    const said = phrases.find((p) => p.class === word);
    // A row kept from this message has who knows it from the start.
    if (word !== undefined && said !== undefined && results.length === 0) {
      const to = word === 'only_you' ? { to: 'bot' as const, bot: g.bot } : { to: 'all' as const };
      const rows = find(said).filter(
        (f) => f.scope.startsWith('space:') || (f.scope === 'owner' && to.to === 'bot'),
      );
      store().tx((t) => {
        if (rows.length === 1) this.#told(t, rows[0]?.id ?? '', to, { space: g.space, ...last });
        else if (rows.length > 1)
          this.#which(t, g, 'Which of these do you mean?', rows, (options) => ({
            ...{ do: 'audience', options, to, messageId: last.id },
          }));
      });
    }
    const forget = phrases.find((p) => p.class === 'forget');
    if (forget === undefined) return;
    const rows = find(forget);
    if (rows.length === 1) await this.#p.forget([rows[0]?.id ?? ''], SAID_SO, g.threadId);
    else if (rows.length > 1)
      store().tx((t) =>
        this.#which(t, g, 'Which of these should I forget?', rows, (options) => ({
          ...{ do: 'forget', options, messageId: last.id },
        })),
      );
  }
  #told(t: Tx, ref: string, to: Audience, m: { space: string; id: string; at: number }): void {
    const { ledger } = this.#p;
    const f = ledger.read(t, ref);
    if (f?.scope === 'owner' && f.validTo === null && to.to === 'bot')
      ledger.narrow(t, f, { bot: to.bot, space: m.space }, m);
    else ledger.audience(t, [ref], to, 'owner');
  }
  #which(
    t: Tx,
    g: Group,
    prompt: string,
    rows: readonly Fact[],
    pending: (options: Record<string, string>) => Pending,
  ): void {
    const options = namesOf(rows.slice(0, 6));
    question(t, this.#p.ledger, g, prompt, [...Object.keys(options), NONE_OF_THEM], pending(options));
  }

  /** The owner has answered one of the cards of this part. */
  async answered(cardId: string): Promise<void> {
    const { store, ledger } = this.#p;
    let threadId = '';
    const refs = store().tx((t): string[] => {
      const card = t
        .prepare("SELECT body, thread_id FROM cards WHERE id = ? AND state = 'resolved'")
        .get([cardId]);
      const asked = t
        .prepare(
          `SELECT after FROM memory_audit a WHERE op = 'asked' AND target = ? AND NOT EXISTS (
             SELECT 1 FROM memory_audit b WHERE b.op = 'answered' AND b.target = a.target)`,
        )
        .get([cardId]);
      if (card === undefined || asked === undefined) return [];
      threadId = String(card['thread_id']);
      const { answer = '' } = JSON.parse(String(card['body'])) as { answer?: string };
      const p = JSON.parse(String(asked['after'])) as Pending;
      ledger.audit(t, { op: 'answered', target: cardId, origin: 'owner' });
      if (p.do === 'replace') {
        if (answer !== REPLACE) return [];
        const kept = ledger.write(t, p.fact);
        t.append({
          ...{ type: 'memory.kept', threadId },
          payload: { threadId, messageId: p.messageId, refs: [kept.id] },
        });
        return [];
      }
      const ref = p.options[answer];
      if (ref === undefined) return [];
      if (p.do === 'forget') return [ref];
      const space = t.prepare('SELECT space FROM threads WHERE id = ?').get([threadId])?.['space'];
      this.#told(t, ref, p.to, { space: String(space), id: p.messageId, at: this.#p.clock.now() });
      return [];
    });
    if (refs.length > 0) await this.#p.forget(refs, SAID_SO, threadId);
  }
  /** Answers that came while nobody listened. */
  async redoAnswers(): Promise<void> {
    const cards = this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT a.target AS id FROM memory_audit a JOIN cards c ON c.id = a.target AND c.state = 'resolved'
           WHERE a.op = 'asked' AND NOT EXISTS (
             SELECT 1 FROM memory_audit b WHERE b.op = 'answered' AND b.target = a.target)`,
        )
        .all(),
    );
    for (const c of cards) await this.answered(String(c['id']));
  }

  // -- The second reading (rule 20)

  /**
   * Reads once more, together, what the owner said in a session that is over or has been still for a while and that no
   * row names. No model is asked when there is nothing of that kind.
   */
  session(threadId: string): Promise<Result[]> {
    return this.#next(async () => {
      const { store, ledger, clock } = this.#p;
      const due = store().readTx((r) => sessionDue(r, threadId, clock.now()));
      if (due === null) return [];
      const { group, key, to } = due;
      const turn = store().readTx((r) => this.#turn(r, group));
      const read = await this.#ask(group, { ...turn, previous: promisesOf(due.said) }, 'session');
      // What code could keep without a model, it has kept after the turn.
      if (read.items === null) return [];
      const { decisions, dropped } = decide(read.items, { ...turn, previous: due.said });
      return store().tx((t) => {
        if (
          t.prepare("SELECT 1 AS n FROM memory_audit WHERE op = 'digest' AND target = ?").get([key]) !==
          undefined
        )
          return [];
        const done = apply(t, ledger, group, decisions);
        const after = { to, refs: done.results.map((x) => x.id), dropped: dropped + done.dropped };
        ledger.audit(t, { op: 'digest', target: key, after: JSON.stringify(after), origin: 'system' });
        for (const m of group.messages)
          this.#tell(
            t,
            group,
            m,
            done.results.filter((x) => x.messageId === m.id),
          );
        this.#promised(t, group, done.results);
        return done.results;
      });
    });
  }
  /** Threads with words that nobody has read twice. */
  unfinished(): string[] {
    return this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT DISTINCT m.thread_id AS id FROM messages m WHERE m.role = 'owner' AND m.created_at > ? AND ${AGAIN}`,
        )
        .all([this.#p.clock.now() - REDO_MS])
        .map((x) => String(x['id'])),
    );
  }
}

const SAID_SO = 'the owner said so';
const NONE_OF_THEM = 'None of them';

const isUnread = (r: Reader, id: string): boolean =>
  r.prepare(`SELECT 1 AS n FROM messages m WHERE m.id = ? AND ${UNREAD}`).get([id]) !== undefined;

const blank = (s: string, start: number, end: number): string =>
  s.slice(0, start) + s.slice(start, end).replace(/[^\n]/g, ' ') + s.slice(end);
/** Where the words of a message begin among those of its group. */
const offsetOf = (g: Group, m: Said): number =>
  g.messages
    .slice(
      0,
      g.messages.findIndex((x) => x.id === m.id),
    )
    .reduce((n, x) => n + x.words.length + 1, 0);
