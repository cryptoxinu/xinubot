import type { Clock } from '../../ports.ts';
import type { Reader } from '../../engine/rows.ts';
import type { EventRow, Store, Tx } from '../../store/index.ts';
import { type Named, heldBack } from './order-words.ts';
import { wordsOfOwner } from './ordered.ts';

/** One word of the owner that something stays here. An empty bot is every one, an empty thread is the whole space. */
interface Kept {
  space: string;
  bot: string;
  threadId: string;
  at: number;
}
/** How far their messages were read, as a number of an event. */
const CURSOR = "account_id = 'kept_back' AND stream = 'owner_words'";
const AT_ONCE = 500;
/** So many events later the place is written down although nothing was found, for the next start. */
const FAR = 2000;

/**
 * Since when the owner keeps something from a bot (R-543, point 3). The moment is written down as such a message comes in,
 * so it holds for every chat of the space, for a run that has not read it yet, and for good: neither newer messages nor
 * the end of that chat take it away. Of their words nothing is kept here.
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
    // A tap has no number, so it is as late as all that was said and allowed before it: behind a clock that was put back,
    // the order would else read as newer and let it through once more.
    const last = t
      .prepare(
        `SELECT max(?, ifnull((SELECT max(created_at) FROM messages), 0),
           ifnull((SELECT max(created_at) FROM approvals), 0)) AS at`,
      )
      .get([this.#clock.now()]);
    this.#put(t, [{ space, bot, threadId: '', at: Number(last?.['at']) }]);
  }

  /**
   * The newest such word that holds for this bot in this chat, or 0. With what has only just come in. One that names the bot
   * holds for it in every space; one for all bots in the space of the chat and in that of the bot.
   */
  since(r: Reader, threadId: string, to: { bot: string; space: string }): number {
    const row = r
      .prepare(
        `SELECT max(created_at) AS at, (SELECT space FROM threads WHERE id = ?1) AS here FROM kept_back
         WHERE thread_id IN ('', ?1)
           AND (bot = ?2 OR bot = '' AND space IN (?3, (SELECT space FROM threads WHERE id = ?1)))`,
      )
      .get([threadId, to.bot, to.space]);
    const spaces = [to.space, String(row?.['here'])];
    let at = Number(row?.['at'] ?? 0);
    for (let from = this.#from(r), isMore = true; isMore;) {
      const found = this.#read(r, from);
      for (const k of found.kept)
        if (
          ['', threadId].includes(k.threadId) &&
          (k.bot === to.bot || (k.bot === '' && spaces.includes(k.space)))
        )
          at = Math.max(at, k.at);
      ({ to: from, isMore } = found);
    }
    return at;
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
    const kept = rows.flatMap((m) =>
      heldBack(wordsOfOwner(m['blocks']), bots).map(({ bot, everywhere }): Kept => ({
        ...{ space: String(m['space']), bot: bot ?? '', at: Number(m['created_at']) },
        threadId: everywhere ? '' : String(m['thread_id']),
      })),
    );
    return { kept, to: last === undefined ? from : Number(last), isMore };
  }
  #put(t: Tx, kept: readonly Kept[]): void {
    const put = t.prepare(
      `INSERT INTO kept_back (space, bot, thread_id, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (space, bot, thread_id) DO UPDATE SET created_at = max(created_at, excluded.created_at)`,
    );
    for (const k of kept) put.run([k.space, k.bot, k.threadId, k.at]);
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
