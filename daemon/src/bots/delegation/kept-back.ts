import type { MessageBlock } from '@xinu/proto';
import type { Clock } from '../../ports.ts';
import { HEAD, type Reader } from '../../engine/rows.ts';
import { ownWords } from '../../memory/pass/own-words.ts';
import { folded, phrasesIn } from '../../memory/pass/phrases.ts';
import type { EventRow, Store, Tx } from '../../store/index.ts';

/** A bot by the names that the owner has for it. */
export interface Named {
  slug: string;
  names: readonly string[];
}
/** The last word of the owner about a bot. An empty bot is every one, an empty thread is the whole space. */
interface Kept {
  space: string;
  bot: string;
  threadId: string;
  at: number;
  /** The number of the event with which it came. */
  seq: number;
}
/** In place of a thread: they have spoken of this bot in some chat, however they wrote its name. */
const SPOKEN = 'spoken';
/**
 * Whom it counts for. `here`: what was said in this chat, and what holds everywhere. `anywhere`: also what was said of the
 * bot in another chat. `taken`: only what holds everywhere, as a tap on "Undo" does.
 */
type Of = 'here' | 'anywhere' | 'taken';
/** How far their messages were read, as a number of an event. */
const CURSOR = "account_id = 'kept_back' AND stream = 'owner_words'";
const AT_ONCE = 500;
/** So many events later the place is written down although nothing was found, for the next start. */
const FAR = 2000;

/**
 * When the owner last had something to say about what a bot may hear (R-543, point 3): they spoke of it by its name, said
 * that something stays between them and whoever hears it, or took back what it was told. What it means is not judged here
 * (R-708): what was allowed before that moment is asked about again, and an order after it is read as any other. The
 * moment is written down as the message comes in, so it holds for a run that has not read it yet, and for good. Of their
 * words nothing is kept here.
 */
export class KeptBack {
  readonly #store: () => Store;
  readonly #clock: Clock;
  readonly #bots: (r: Reader) => Named[];
  /** Null until the first look. */
  #readTo: number | null = null;

  constructor(o: { store: () => Store; clock: Clock; bots: (r: Reader) => Named[] }) {
    this.#store = o.store;
    this.#clock = o.clock;
    this.#bots = o.bots;
  }

  /** At the start: whatever came while nobody read it. */
  look(): void {
    const store = this.#store();
    for (let isMore = true; isMore;) {
      const { from, found } = store.readTx((r) => {
        const from = this.#from(r);
        return { from, found: this.#read(r, from) };
      });
      const { kept, to } = found;
      if (kept.length > 0 || to - from >= FAR)
        store.tx((t) => {
          this.#write(t, kept, to);
        });
      this.#readTo = to;
      isMore = found.isMore;
    }
  }
  saw(events: readonly EventRow[]): void {
    if (this.#readTo !== null && events.some(isOfOwner)) this.look();
  }

  /** The owner has taken back what that bot was told, which is a "don't tell" with a tap. */
  takenBack(t: Tx, { bot, space }: { bot: string; space: string }): void {
    // The card has just changed in this transaction, and that event is the tap: all that came before it has a lower number.
    const seq = Number(t.prepare(`SELECT ${HEAD} AS seq`).get()?.['seq']);
    this.#put(t, [{ space, bot, threadId: '', at: this.#clock.now(), seq }]);
  }

  /** The number of the newest such word for this bot, or 0. With what has only just come in. */
  since(r: Reader, threadId: string, to: { bot: string; space: string }, of: Of = 'here'): number {
    const row = r
      .prepare(
        `SELECT max(seq) AS seq, (SELECT space FROM threads WHERE id = ?1) AS here FROM kept_back
         WHERE (thread_id = '' OR (?4 <> 'taken' AND thread_id = ?1) OR (?4 = 'anywhere' AND thread_id = '${SPOKEN}'))
           AND (bot = ?2 OR bot = '' AND space IN (?3, (SELECT space FROM threads WHERE id = ?1)))`,
      )
      .get([threadId, to.bot, to.space, of]);
    const spaces = [to.space, String(row?.['here'])];
    const threads = ['', ...(of === 'taken' ? [] : [threadId]), ...(of === 'anywhere' ? [SPOKEN] : [])];
    let since = Number(row?.['seq'] ?? 0);
    for (let from = this.#from(r), isMore = true; isMore;) {
      const found = this.#read(r, from);
      for (const k of found.kept)
        if (threads.includes(k.threadId) && (k.bot === to.bot || (k.bot === '' && spaces.includes(k.space))))
          since = Math.max(since, k.seq);
      ({ to: from, isMore } = found);
    }
    return since;
  }

  #from(r: Reader): number {
    if (this.#readTo !== null) return this.#readTo;
    return Number(r.prepare(`SELECT position FROM cursors WHERE ${CURSOR}`).get()?.['position'] ?? 0);
  }
  #read(r: Reader, from: number): { kept: Kept[]; to: number; isMore: boolean } {
    const rows = r
      .prepare(
        `SELECT e.seq, m.thread_id, m.blocks, m.created_at, h.space FROM events e
           JOIN messages m ON m.id = e.payload ->> '$.message.id' JOIN threads h ON h.id = m.thread_id
         WHERE e.seq > ? AND e.type = 'message.created' AND m.role = 'owner' AND m.source = 'owner'
         ORDER BY e.seq LIMIT ${AT_ONCE}`,
      )
      .all([from]);
    const isMore = rows.length === AT_ONCE;
    const last = rows.at(-1)?.['seq'];
    const bots = rows.length === 0 ? [] : this.#bots(r);
    const kept = rows.flatMap((m) => {
      const words = ownWords(JSON.parse(String(m['blocks'])) as MessageBlock[]);
      return spokenIn(words, String(m['thread_id']), bots).map((of): Kept => ({
        ...of,
        ...{ space: String(m['space']), at: Number(m['created_at']), seq: Number(m['seq']) },
      }));
    });
    return { kept, to: last === undefined ? from : Number(last), isMore };
  }
  #put(t: Tx, kept: readonly Kept[]): void {
    const put = t.prepare(
      `INSERT INTO kept_back (space, bot, thread_id, created_at, seq) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (space, bot, thread_id) DO UPDATE SET created_at = excluded.created_at, seq = excluded.seq
         WHERE seq < excluded.seq`,
    );
    for (const k of kept) put.run([k.space, k.bot, k.threadId, k.at, k.seq]);
  }
  #write(t: Tx, kept: readonly Kept[], to: number): void {
    this.#put(t, kept);
    t.prepare(
      `INSERT INTO cursors (account_id, stream, position, created_at) VALUES ('kept_back', 'owner_words', ?, ?)
       ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
    ).run([String(to), this.#clock.now()]);
  }
}

const isOfOwner = ({ type, payload }: EventRow): boolean =>
  type === 'message.created' &&
  (payload as { message?: { role?: string; source?: string } }).message?.source === 'owner';

/**
 * Of whom a message of the owner speaks. What it says of them is for the reader of orders. To call a bot with an @ is to
 * speak to it. A name in small letters can be a word as well, "research the price", so a guest is shown less only for a
 * name as it is written.
 */
export function spokenIn(
  words: string,
  threadId: string,
  bots: readonly Named[],
): Pick<Kept, 'bot' | 'threadId'>[] {
  // The words by which memory hears that a thing is for one bot alone.
  const isForNobody = phrasesIn(words, { answersBot: false }).some((p) => p.class === 'only_you');
  const held = folded(words);
  const named = bots.flatMap(({ slug, names }) => {
    // A pattern for each name of each bot would be compiled with every message, so only for those that stand in it.
    const there = names.filter((n) => held.includes(folded(n)));
    const has = (flags: string): boolean =>
      there.some((n) =>
        new RegExp(`(?<![\\p{L}\\p{N}_@-]|@\\[)${RegExp.escape(n)}(?![\\p{L}\\p{N}_-])`, flags).test(words),
      );
    return [...(has('u') ? [threadId] : []), ...(has('iu') ? [SPOKEN] : [])].map((at) => ({
      bot: slug,
      threadId: at,
    }));
  });
  return [...(isForNobody ? [{ bot: '', threadId: '' }] : []), ...named];
}
