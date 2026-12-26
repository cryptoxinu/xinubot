import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError, diskError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { Tx } from '../store/index.ts';
import * as rows from './state.ts';
import { FIRST_KINDS, LATER_KINDS, type TakenKind } from './taken.ts';

const MINUTE = 60_000;
/** After so long the owner hears what holds their bots up. A start of the daemon can take a minute or two by itself. */
const TOLD_AFTER_MS = 10 * MINUTE;
const CODE = 'update_rest_waits';

/**
 * Takes these away in the data of before, as the owner did it in the newer one. It throws when it cannot yet, and is asked
 * again. What is gone already is no fault. `ours`: the name of a purge that it begins.
 */
export type TakeAgain = (ids: readonly string[], ours: (tombstoneId: string) => void) => Promise<void>;

/** No names: the notice stands in one conversation, and a bot or an automation may belong to another space. */
const WHAT: Partial<Record<TakenKind, string>> = {
  features: 'the parts on trial that you had switched off',
  bots: 'the bots that you had put away',
  automations: 'the automations that you had switched off or paused',
};
const FULL =
  'The disk of your Mac is full. Make room on it: then it goes on by itself within a minute, and you can let your bots go on.';
const OTHER =
  'Xinu Bot tries it again each minute. If that does not help, restart your Mac. If it stays like this, take the next version as soon as "Update" offers one. Until then your bots stand still, and nothing of yours is lost.';

interface Parts {
  host: () => Host;
  wait: (ms: number) => Promise<void>;
  isOver: () => boolean;
}

/** Whatever the owner took away after the copy was made does not come back with it (R-542, point 14). */
export class TakesAgain {
  readonly #p: Parts;
  readonly #how = new Map<TakenKind, TakeAgain>();
  /** Purges of ours and not of the owner, of which nobody has to be told. */
  readonly #ours = new Set<string>();
  /** Two lines, as a house that does not answer must not hold up what the bots wait for. */
  #first: Promise<void> = Promise.resolve();
  #later: Promise<void> = Promise.resolve();
  #isSoon = false;
  /** What failed when it was tried last, and whether that was for want of room. */
  readonly #failed = new Map<TakenKind, { isFull: boolean }>();
  #isWatched = false;
  #isTold = false;

  constructor(p: Parts) {
    this.#p = p;
  }

  on(kind: TakenKind, fn: TakeAgain): void {
    this.#how.set(kind, fn);
  }
  isOurs(tombstoneId: string): boolean {
    return this.#ours.has(tombstoneId);
  }

  /** What cannot go yet goes later. */
  begin(): void {
    const first = this.#rests();
    this.#later = Promise.all([this.#later, first]).then(() => this.#take(LATER_KINDS));
  }
  async over(): Promise<void> {
    await this.#first;
    await this.#later;
  }
  #rests(): Promise<void> {
    return (this.#first = this.#first.then(() => {
      this.#watch();
      return this.#take(FIRST_KINDS);
    }));
  }

  async #take(kinds: readonly TakenKind[]): Promise<void> {
    const { store, clock, log } = this.#p.host();
    for (const kind of kinds) {
      if (this.#p.isOver()) return;
      try {
        const ids = store.readTx(rows.againIn)[kind];
        const how = this.#how.get(kind);
        if (ids === undefined || how === undefined) continue;
        await how(ids, (id) => this.#ours.add(id));
        this.#failed.delete(kind);
        store.tx((t) => {
          const left = rows.againIn(t);
          delete left[kind];
          rows.putAgain(t, left, clock.now());
          if (this.#owed(t).length === 0)
            for (const id of toldIn(t)) t.updateCard(id, { state: 'superseded' });
        });
      } catch (e) {
        log.error('update.again', e, { kind });
        const why = diskError(e);
        this.#failed.set(kind, { isFull: why instanceof XinuError && why.code === 'disk_low' });
        if (FIRST_KINDS.includes(kind)) this.#soon();
      }
    }
  }
  /** The owner cannot let the bots go on before this is done, so nobody waits an hour for it. */
  #soon(): void {
    if (this.#isSoon) return;
    this.#isSoon = true;
    void this.#p.wait(MINUTE).then(() => {
      this.#isSoon = false;
      void this.#rests();
    });
  }

  /** What would work, against the owner's word, if the bots went on now. */
  #owed(r: Reader): TakenKind[] {
    const left = rows.againIn(r);
    return FIRST_KINDS.filter((kind) => left[kind] !== undefined && this.#how.has(kind));
  }
  /** Why the bots cannot go on yet, and what the owner can do about it. Null: this does not hold them up. */
  holdsUp(r: Reader): string | null {
    const owed = this.#owed(r);
    if (owed.length === 0) return null;
    const failed = owed.filter((kind) => this.#failed.has(kind));
    if (failed.length === 0) return `First ${listed(owed)} are put to rest again. Try it in a moment`;
    // Whoever shows a refusal puts the last dot.
    return this.#words(failed).replace(/\.$/, '');
  }
  #words(kinds: TakenKind[]): string {
    const isFull = kinds.some((kind) => this.#failed.get(kind)?.isFull === true);
    return `Your bots cannot go on yet: after the way back ${listed(kinds)} could not be put to rest again. ${isFull ? FULL : OTHER}`;
  }

  /** Also for a try that neither ends nor fails. */
  #watch(): void {
    if (this.#isWatched || this.#isTold) return;
    const { store, log } = this.#p.host();
    try {
      if (store.readTx((r) => this.#owed(r)).length === 0) return;
    } catch (e) {
      return log.error('update.again', e);
    }
    this.#isWatched = true;
    void this.#p.wait(TOLD_AFTER_MS).then(() => {
      this.#isWatched = false;
      if (this.#p.isOver()) return;
      try {
        store.tx((t) => {
          const owed = this.#owed(t);
          if (owed.length > 0 && toldIn(t).length === 0)
            putNotice(t, { code: CODE, text: this.#words(owed) });
        });
        this.#isTold = true;
      } catch (e) {
        // A full disk takes no notice either. "Resume" says the same, and the next try begins to wait anew.
        log.error('update.again', e);
      }
    });
  }
}

/** The notices of it that nobody has answered, from before a new start too. */
const toldIn = (t: Tx): string[] =>
  t
    .prepare(
      `SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?`,
    )
    .all([CODE])
    .map((row) => String(row['id']));

function listed(kinds: readonly TakenKind[]): string {
  const all = kinds.flatMap((kind) => WHAT[kind] ?? []);
  return all.length < 2 ? all.join() : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
}
