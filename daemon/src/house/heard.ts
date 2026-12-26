import type { HouseCandidate } from '@xinu/proto';
import type { Candidate, Heard } from '@xinu/proto/house';
import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { readHouse } from './rows.ts';
import { says } from './words.ts';

/** A thing that is first heard later than this after the first adding is a new one, and not one that was there (rule 9). */
const NEW_MS = 60 * 60_000;
/** Of what was heard once and never added. Whoever fills it loses the oldest, never what he said is not his. */
const MOST_SEEN = 2_000;

/** What is at home and not ours: held in memory, as it was heard. Only what must outlast a start has a row. */
export class HeardThings {
  readonly #clock: Clock;
  readonly #things = new Map<string, Candidate>();
  readonly #waiting = new Map<string, () => void>();
  counted: Heard = { hubs: 0, speakers: 0, borderRouters: 0 };

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Returns whether a list on a screen is another now. */
  took(t: Tx, c: Candidate, isGone: boolean): boolean {
    const before = this.#things.get(c.key);
    if (isGone || c.known) return this.#things.delete(c.key);
    this.#things.set(c.key, c);
    this.#waiting.get(c.key)?.();
    this.#note(t, c.key);
    return JSON.stringify(before) !== JSON.stringify(c);
  }

  #note(t: Tx, key: string): void {
    const now = this.#clock.now();
    const first = readHouse(t)?.firstAddedAt ?? null;
    const isNew = first !== null && now - first > NEW_MS;
    const { changes } = t
      .prepare(
        `INSERT INTO house_seen (key, first_at, is_new, not_mine, created_at) VALUES (?1, ?2, ?3, 0, ?2)
         ON CONFLICT (key) DO NOTHING`,
      )
      .run([key, now, isNew ? 1 : 0]);
    if (changes > 0)
      t.prepare(
        `DELETE FROM house_seen WHERE not_mine = 0 AND key NOT IN
           (SELECT key FROM house_seen ORDER BY first_at DESC, key LIMIT ?)`,
      ).run([MOST_SEEN]);
  }

  /** Whether something says this of itself that no driver of ours speaks to. */
  isUnspoken = (key: string): boolean => this.#things.get(key)?.way === 'none';

  /** It has been added, or the server is somewhere else. */
  clear(): boolean {
    const had = this.#things.size > 0;
    this.#things.clear();
    this.counted = { hubs: 0, speakers: 0, borderRouters: 0 };
    return had;
  }

  list(r: Reader): HouseCandidate[] {
    const rows = new Map(
      r
        .prepare('SELECT key, is_new, not_mine FROM house_seen')
        .all([])
        .map((row) => [String(row['key']), row]),
    );
    return [...this.#things.values()]
      .filter((c) => rows.get(c.key)?.['not_mine'] !== 1)
      .map((c) => ({
        ...{ key: c.key, driver: c.driver, sign: c.sign, shown: c.shown, way: c.way, says: says(c) },
        isNew: rows.get(c.key)?.['is_new'] === 1,
        ...(c.kind === undefined ? {} : { kind: c.kind }),
        ...(c.maker === undefined ? {} : { maker: c.maker }),
      }))
      .sort((a, b) => Number(b.isNew) - Number(a.isNew) || (a.key < b.key ? -1 : 1));
  }

  notMine(t: Tx, key: string, isNotMine: boolean): void {
    const { changes } = t
      .prepare('UPDATE house_seen SET not_mine = ? WHERE key = ?')
      .run([isNotMine ? 1 : 0, key]);
    if (changes === 0) throw new XinuError('not_found', 'no such thing was heard');
  }

  /** Until a program that has just started has heard it too, or the time is over. */
  async until(key: string, ms: number): Promise<void> {
    if (this.#things.has(key)) return;
    await new Promise<void>((resolve) => {
      const timer = this.#clock.setTimer(ms, resolve);
      this.#waiting.set(key, () => {
        timer.cancel();
        resolve();
      });
    });
    this.#waiting.delete(key);
  }
}
