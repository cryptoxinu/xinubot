import { idMaker } from '../ids.ts';
import type { EventRow, SqlDriver, Tx } from '../store/index.ts';
import { Reach } from './reach.ts';
import { leftIn, leftOf, whereItStands } from './space-scan.ts';
import {
  Files,
  type Held,
  type Looked,
  type WithdrawParts,
  type Withdrawal,
  type Words,
  again,
  familyOf,
  isLate,
  nothingToRewrite,
} from './withdraw-files.ts';
import { Rows } from './withdraw-rows.ts';
import { rewriteSpace } from './withdraw-space.ts';
import { inThreads } from './withdraw-values.ts';

export { type Looked, type Words, isLate } from './withdraw-files.ts';

/*
 * A value that stood in plain words for a while goes out of everything that was made of them (R-312, step 5; SEC-101;
 * R-545): where it stood, the stand-in of its item stands. It is no purge of whole rows, as the rest of the conversation
 * stays and the bot goes on with it. Only what memory made of it goes as a whole, by the purger.
 *
 * How far it goes is decided by the value alone (`Reach`). A marked one stands nowhere by chance, so it goes out of the
 * whole space. A plain one can be an ordinary word: it goes out of what was made after it was said, and elsewhere only
 * where it stands as this secret. It never goes out of other words of the owner, nor out of an approval that waits for
 * something else.
 *
 * In a long history that would hold up everything else, so there it is done in slices behind the message (`withdraw-slowly.ts`).
 */

type Reader = Pick<SqlDriver, 'prepare'>;

/** Ordinary words alone are reported without a removal. */
export type Withdrawn = { tombstone: null; left: number } | Removed;
interface Removed {
  /** The events that say something else now. */
  seqs: number[];
  /** The conversations, cards and views that a device can have with the old words, on its screen or among its notices. */
  reworded: string[];
  threads: readonly string[];
  /** The first time that the words may have been read. */
  from: number;
  tombstone: string;
  /** Places where a word stands that can be an ordinary one, and that nothing says to be the secret. */
  left: number;
}
/** A withdrawal that is worked out, for one transaction. */
export interface Plan {
  /** There is more than goes into one transaction. Then `apply` is not called, and this is what was found. */
  slowly: { held: Held; words: Words } | null;
  /** After the owner's words were written as they are from here on. Null: the value stood nowhere. */
  apply(t: Tx): Withdrawn | null;
  /** After the commit. Until the runs that are at work have ended, the redactor keeps the words out of what they give. */
  done(): void;
  /** Nothing was committed. */
  release(): void;
}
/** `isLong`: what else the owner said is written later, with the rest. */
type First<T> = (t: Tx, isLong: boolean) => T | null;
/** `o`: null when the value stood nowhere. */
type Last<T> = (t: Tx, value: T, o: Withdrawn | null) => void;

const TRIES = 5;
/**
 * So many messages of a space are looked through, and so many rows written, in one transaction. A machine of GitHub's needs
 * about 50 ms for a thousand.
 */
const MOST_AT_ONCE = 1_000;
const threadsOf = (r: Reader, space: string): string[] =>
  r
    .prepare('SELECT id FROM threads WHERE space = ?')
    .all([space])
    .map((x) => String(x['id']));
/** Takes words out of a conversation, wherever it is stored. */
export class Withdrawals {
  readonly #p: WithdrawParts;
  readonly files: Files;
  /** Conversations with a run that had read the words, and what lets the redactor forget them. */
  #held: { threads: readonly string[]; release: () => void }[] = [];

  constructor(p: WithdrawParts) {
    this.#p = p;
    this.files = new Files(p);
  }

  /**
   * `first` runs in the same transaction, before anything is taken out, and writes what the owner said as it is from here
   * on; null from it: nothing is to be done. From here on until the runs that are at work have ended, the redactor keeps
   * the words out of all that is stored or sent, as a run may have them in its memory. `later` runs in the place of `last`
   * when the rest is too much for one transaction, and has what was found.
   */
  async run<T>(
    o: Words,
    first: First<T>,
    { last, later }: { last: Last<T>; later: (t: Tx, held: Held) => void },
  ): Promise<T | null> {
    const held = await this.hold(o);
    try {
      if (this.#isLong(o, held)) {
        const done = this.#p.store().tx((t) => {
          const value = first(t, true);
          if (value !== null) later(t, held);
          return value;
        });
        if (done === null) held.release();
        return done;
      }
      for (let n = 1; ; n++) {
        const w = await this.files.prepare(o, held);
        const left = await this.#leftBeside(w, o, held);
        try {
          const done = this.#p.store().tx((t) => {
            const value = first(t, false);
            if (value !== null) last(t, value, this.#apply(t, w, o, held, left));
            return value;
          });
          if (done === null) held.release();
          else this.done(held, w?.threads ?? []);
          return done;
        } catch (e) {
          if (!isLate(e) || n === TRIES) throw e;
        }
      }
    } catch (e) {
      held.release();
      throw e;
    }
  }
  /**
   * Looks where the words stand, for a plan that is made once they are sealed. It can take a while, and between the seal
   * and the transaction the vault must stay as it is.
   */
  look(
    o: Omit<Words, 'swaps' | 'others' | 'isInQuestion'>,
    values: readonly { words: string; title: string }[],
  ): Promise<Looked> {
    const swaps = values.map(({ words, title }) => ({ words, item: '', standIn: `[vault: ${title}]` }));
    return this.hold({ ...o, swaps, others: [] });
  }
  /** The same for a transaction of somebody else. An error of `apply` that `isLate` tells of asks for another plan. */
  async plan(o: Words, looked: Looked): Promise<Plan> {
    const held = await this.hold(o, looked);
    try {
      const slowly = this.#isLong(o, held) ? { held, words: o } : null;
      const w = slowly === null ? await this.files.prepare(o, held) : null;
      const left = slowly === null ? await this.#leftBeside(w, o, held) : 0;
      if (w === null && slowly === null) held.release();
      return {
        slowly,
        apply: (t) => this.#apply(t, w, o, held, left),
        done: () => {
          if (w !== null) this.done(held, w.threads);
        },
        release: held.release,
      };
    } catch (e) {
      held.release();
      throw e;
    }
  }

  #isLong(o: Words, held: Held): boolean {
    if (nothingToRewrite(o, held)) return false;
    const { threads, rows } = held.stands;
    return (
      rows.length > MOST_AT_ONCE ||
      this.#p.store().readTx((r) => {
        const isMore = (sql: string, of: string): boolean =>
          Number(r.prepare(`SELECT count(*) AS n FROM (${sql} LIMIT ${MOST_AT_ONCE + 1})`).get([of])?.['n']) >
          MOST_AT_ONCE;
        const list = JSON.stringify([...threads.keys(), o.threadId]);
        return (
          isMore(
            'SELECT 1 FROM messages m JOIN threads th ON th.id = m.thread_id WHERE th.space = ?1',
            o.space,
          ) || isMore(`SELECT 1 FROM events WHERE thread_id ${inThreads}`, list)
        );
      })
    );
  }
  /** How often ordinary words stand in the space where nothing is taken out. It is no matter for a transaction. */
  async #leftBeside(w: Withdrawal | null, o: Words, { reach }: Held): Promise<number> {
    return w === null ? leftOf(this.#p.store(), o.space, reach) : 0;
  }

  /** From here on nothing new holds the words. */
  withhold(o: Words): { reach: Reach; threads: readonly string[]; release: () => void } {
    const { store, redactor, clock } = this.#p;
    const [family, space] = store().readTx((r) => [familyOf(r, o.threadId), threadsOf(r, o.space)] as const);
    const reach = new Reach(o, family);
    const others = space.filter((id) => !reach.isHere(id));
    const ends = [
      redactor().withhold({ threads: family, swaps: reach.at(o.threadId, clock().now()), was: o.was }),
      redactor().withhold({ threads: others, swaps: reach.least(null) }),
    ];
    return { reach, threads: [...family, ...others], release: () => ends.forEach((end) => end()) };
  }
  /** The same, and looks where the words stand. */
  async hold(o: Words, looked?: Looked, tombstone = idMaker(this.#p.clock())('tmb')): Promise<Held> {
    const { store, blobs, clock, purger } = this.#p;
    const held = this.withhold(o);
    const { reach, release } = held;
    const about = { ...held, tombstone };
    if (looked !== undefined) {
      looked.release();
      return { ...looked, ...about };
    }
    try {
      const at = clock().now();
      const stands = await whereItStands({ store: store(), blobs: blobs() }, o.space, reach);
      const memory = stands.memory.length === 0 ? null : await purger().gather(stands.memory);
      return { at, stands, memory, ...about };
    } catch (e) {
      release();
      throw e;
    }
  }
  done({ threads, release, memory }: Held, touched: readonly string[]): void {
    this.#held.push({ threads: [...new Set([...threads, ...touched])], release });
    this.#letGo();
    if (memory !== null) void this.#p.purger().resume();
  }
  /** Called with what was committed. */
  saw(events: readonly EventRow[]): void {
    if (this.#held.length > 0 && events.some((e) => e.type === 'run.state')) this.#letGo();
  }
  #letGo(): void {
    const isAtWork = (threads: readonly string[]): boolean =>
      this.#p
        .store()
        .readTx(
          (r) =>
            r
              .prepare(`SELECT 1 AS n FROM runs WHERE thread_id ${inThreads} AND state = 'running' LIMIT 1`)
              .get([JSON.stringify(threads)]) !== undefined,
        );
    this.#held = this.#held.filter((h) => {
      if (isAtWork(h.threads)) return true;
      h.release();
      return false;
    });
  }

  #apply(t: Tx, w: Withdrawal | null, o: Words, held: Held, left: number): Withdrawn | null {
    const { at, reach, stands, memory, tombstone } = held;
    if (w === null) return left === 0 ? null : { tombstone: null, left };
    const { blobs, clock, purger, indexer } = this.#p;
    if (!this.files.isAsSeen(t, w, at)) throw again();
    for (const b of w.blobs) this.files.put(t, b);
    this.files.dropLeft(t, w.left, w.from);
    for (const { id } of w.actions) this.files.blank(t, id, held);
    const said = [...(o.source === null ? [] : [o.source]), ...o.others];
    const { seqs, reworded } = new Rows(t, w, { said, since: o.since, blobs: blobs() }, reach).change();
    forgetSearches(t, stands.searches);
    const { space, threadId } = o;
    const parts = { t, blobs: blobs(), clock: clock(), space, threadId, tombstone, threads: w.threads };
    rewriteSpace({ ...parts, indexer: indexer(), seqs, reworded }, stands.rows, reach);
    if (memory !== null && memory.named.length > 0) purger().begin(t, memory, false);
    return { seqs, reworded, threads: w.threads, from: w.from, tombstone, left: leftIn(t, o.space, reach) };
  }
}

export const forgetSearches = (t: Tx, searches: readonly string[]): void =>
  void t
    .prepare("UPDATE recall_log SET query = '', items = '[]' WHERE id IN (SELECT value FROM json_each(?))")
    .run([JSON.stringify(searches)]);
