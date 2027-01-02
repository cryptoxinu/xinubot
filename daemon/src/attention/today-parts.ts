import type { Today, TodayPart, TodayRow } from '@xinu/proto';
import { SPACES } from '../bots/names.ts';
import type { Reader } from '../engine/rows.ts';
import type { Visibility } from '../gateway/private.ts';
import { Registry } from '../registry.ts';

/** The parts that another part of the daemon may add rows to: a meeting, a parcel, somebody who waits, a draft. */
export type OpenPart = 'now' | 'due' | 'coming' | 'people' | 'prepared';
/** Code, no model and no request. It gives only what this device may see. */
export type TodaySource = (r: Reader, space: string, now: number, seen: Visibility) => TodayRow[];

const registered = new Registry<string, { part: OpenPart; rows: TodaySource }>('part of Today');
/** In `wire`. Two under one name are refused, and the order within a part is that of the names. */
export const registerTodayPart = (name: string, part: OpenPart, rows: TodaySource): void =>
  registered.add(name, { part, rows });

/** What the other parts of the daemon have for one part. One that fails is left out and named. */
export function registeredRows(
  part: OpenPart,
  o: { r: Reader; now: number; seen: Visibility; failed: (name: string, e: unknown) => void },
): TodayRow[] {
  return registered
    .keys()
    .toSorted()
    .flatMap((name) => {
      const source = registered.get(name);
      if (source?.part !== part) return [];
      try {
        return SPACES.flatMap((space) => source.rows(o.r, space, o.now, o.seen));
      } catch (e) {
        o.failed(name, e);
        return [];
      }
    });
}

const TITLE_CHARS = 80;
const WHY_CHARS = 200;
const MOST_ROWS = 200;
/** One line of at most so many characters. */
export function lineOf(text: string, most: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= most) return line;
  // Never half of a character that is written as two.
  return `${line.slice(0, most - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}
const fitted = ({ why, ...row }: TodayRow): TodayRow => ({
  ...row,
  title: lineOf(row.title, TITLE_CHARS),
  ...(why === undefined ? {} : { why: lineOf(why, WHY_CHARS) }),
});

/** What only tells: nothing on a day that has no more than this needs the owner. */
const TELLS: readonly TodayPart['name'][] = ['done', 'held_back'];

/** The parts in their order, each left out when it is empty (R-455, points 1 and 2). */
export function asToday(asOf: number, all: readonly TodayPart[], next: TodayRow | null): Today {
  const parts = all
    .filter((p) => p.rows.length > 0)
    .map((p) => ({ ...p, rows: p.rows.slice(0, MOST_ROWS).map(fitted) }));
  return {
    ...{ asOf, quiet: parts.every((p) => TELLS.includes(p.name)), parts },
    ...(next === null ? {} : { next: fitted(next) }),
  };
}
