import type { HouseCandidate, HouseKind } from '@xinu/proto';
import type { Candidate, Heard } from '@xinu/proto/house';
import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { KINDS } from './describe/check.ts';
import { isNearOrigin, originOf } from './describe/near.ts';
import { codedFor } from './makers/index.ts';
import { HEARD_AS } from './makers/sonos/index.ts';
import { readHouse } from './rows.ts';
import { says } from './words.ts';

/** A thing that is first heard later than this after the first adding is a new one, and not one that was there (rule 9). */
const NEW_MS = 60 * 60_000;
/** Of what was heard once and never added. Whoever fills it loses the oldest, never what he said is not his. */
const MOST_SEEN = 2_000;

/** They pass on what they are told to other things, and a connector of a bot is for one thing alone (R-631). */
const HUBS: ReadonlySet<string> = new Set(['hue', 'home_assistant', 'lutron']);

const isSpeaker = (c: Candidate): boolean => c.key.startsWith(HEARD_AS);

export const isNotMine = (r: Reader, key: string): boolean =>
  r.prepare('SELECT 1 AS n FROM house_seen WHERE key = ? AND not_mine = 1').get([key]) !== undefined;

export const excludedSpeakers = (r: Reader): string[] =>
  r
    .prepare('SELECT key FROM house_seen WHERE not_mine = 1')
    .all([])
    .flatMap(({ key }) => (String(key).startsWith(HEARD_AS) ? [String(key).slice(HEARD_AS.length)] : []));

/** What is at home and not ours: held in memory, as it was heard. Only what must outlast a start has a row. */
export class HeardThings {
  readonly #clock: Clock;
  readonly #things = new Map<string, Candidate>();
  readonly #waiting = new Map<string, () => void>();
  /** Whether anything here can speak to one thing at home. Else a speaker that is heard is only counted. */
  readonly #isNearOpen: boolean;
  counted: Heard = { hubs: 0, speakers: 0, borderRouters: 0 };

  constructor(clock: Clock, isNearOpen = false) {
    [this.#clock, this.#isNearOpen] = [clock, isNearOpen];
  }

  /** Returns whether a list on a screen is another now. */
  took(t: Tx, c: Candidate, isGone: boolean): boolean {
    if (isSpeaker(c) && !this.#isNearOpen) return false;
    const before = this.#things.get(c.key);
    if (isGone || c.known) return this.#things.delete(c.key);
    const known = this.#ofOurs(c);
    this.#things.set(c.key, known);
    this.#waiting.get(c.key)?.();
    this.#note(t, c.key);
    return JSON.stringify(before) !== JSON.stringify(known);
  }
  /** Code of ours speaks to it, so the owner can add it with a tap. */
  #ofOurs(c: Candidate): Candidate {
    const maker = codedFor(c.key);
    if (maker === undefined || !this.#isNearOpen || !isNearOrigin(originOf(c.key))) return c;
    return { ...c, way: 'nothing', maker: maker.d.name };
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

  /** What a thing calls itself, for the owner to know it by. */
  shownOf = (key: string): string | null => this.#things.get(key)?.shown ?? null;
  /** The kind that a thing announces, where that says what it moves. A relay says nothing of what hangs on it. */
  kindOf(key: string): HouseKind | undefined {
    const kind = this.#things.get(key)?.kind;
    return kind === 'plug' || kind === 'switch' ? undefined : kind;
  }
  /** Why no connector of a bot may be for the thing with this key, for that bot. Null: it may. */
  whyNoConnector(r: Reader, key: string): string | null {
    const c = this.#things.get(key);
    if (c === undefined || (c.way !== 'none' && codedFor(key) === undefined))
      return 'nothing at home that waits for a way says this of itself now: take the key from the list of what is heard';
    if (isNotMine(r, key)) return 'the owner has said that this thing is not theirs';
    if (c.isBridge === true || HUBS.has(c.driver))
      return 'this is a hub: it passes on what it is told to other things, and a connector is for one thing alone';
    if (c.kind !== undefined && !KINDS.includes(c.kind))
      return 'no connector is for a thing of this kind: a lock, a garage, an alarm, a camera, what heats, a door, a window or what lets water run';
    return null;
  }

  /** It has been added, or the server is somewhere else. */
  clear(): boolean {
    const had = this.#things.size > 0;
    this.#things.clear();
    this.counted = { hubs: 0, speakers: 0, borderRouters: 0 };
    return had;
  }

  /** The ids of the speakers that are heard now, and of those that are not the owner's, heard or not. */
  speakers(r: Reader): { heard: string[]; notMine: string[] } {
    const refOf = (key: string): string => key.slice(HEARD_AS.length);
    return {
      heard: [...this.#things.values()].filter(isSpeaker).map((c) => refOf(c.key)),
      notMine: excludedSpeakers(r),
    };
  }

  /** `added`: what stands in the house already. `hasSpeakers`: the speakers of the home came with the first of them. */
  list(r: Reader, hasSpeakers = false, added: ReadonlySet<string> = new Set()): HouseCandidate[] {
    const rows = new Map(
      r
        .prepare('SELECT key, is_new, not_mine FROM house_seen')
        .all([])
        .map((row) => [String(row['key']), row]),
    );
    return [...this.#things.values()]
      .filter(
        (c) => rows.get(c.key)?.['not_mine'] !== 1 && !(hasSpeakers && isSpeaker(c)) && !added.has(c.key),
      )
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
