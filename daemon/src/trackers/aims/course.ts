import { isLog } from '../../capture/entry.ts';
import { dayFrom, dayNumber, entriesOf, figureOf, measuredBy } from '../../capture/series.ts';
import type { Reader } from '../../engine/rows.ts';
import { dayOf, ownerZone } from '../../engine/zone.ts';
import type { Keepers } from '../keeper.ts';
import { query } from '../query.ts';
import type { Collection } from '../types.ts';
import { daysTo, spanOn } from './days.ts';
import type { State, What } from './types.ts';

/** A tenth of the way is no reason to say something. */
const ALLOWED = 0.1;
/** Sums of numbers with a point come out a hair beside what they are. */
const exact = (n: number): number => Math.round(n * 1e6) / 1e6;

export interface Level {
  n: number;
  /** The day of the newest thing that it says. Null: there is none. */
  day: string | null;
}
/** Whether the rows are one thing at one time after the other, so that the newest says where it stands. */
const isSeries = ({ schema }: Collection): boolean =>
  isLog(schema) || schema.fields.some((f) => f.type === 'date' && schema.key.includes(f.name));

/**
 * Where it stands by the rows from one day to another, both with them. Code counts and adds, over every row and with what
 * the part that keeps the tracker says of it: what may be a payment for the second time is in no sum.
 */
export function levelOf(
  r: Reader,
  c: Collection,
  keepers: Pick<Keepers, 'ifThere'>,
  what: Pick<What, 'counts' | 'field' | 'where' | 'goal'>,
  days: { since: string; to: string },
): Level {
  const { counts, where, goal } = what;
  const keeper = keepers.ifThere(c.slug);
  const found = query(r, c, { where, sort: [], limit: 1 }).every();
  const rows = keeper === null ? found : found.map((x) => ({ ...x, data: keeper.counted(x.data) }));
  const [first, last] = [dayNumber(days.since), dayNumber(days.to)];
  const all = entriesOf(r, c, rows);
  const newest = (of: readonly { day: number }[]): string | null =>
    of.length === 0 ? null : dayFrom(Math.max(...of.map((e) => e.day))).toString();
  if (counts === 'entries') {
    const of = all.filter((e) => e.day >= first && e.day <= last);
    return { n: of.length, day: newest(of) };
  }
  const by = measuredBy(c, what.field);
  if (by === null) return { n: 0, day: null };
  const figures = all.flatMap((e, i) => {
    const f = figureOf(e, by);
    const zoned = dayOf(rows[i]?.updatedAt ?? e.at, ownerZone(r)).name;
    return f === null || f.currency !== goal.currency ? [] : [{ ...e, n: f.n, written: dayNumber(zoned) }];
  });
  const sum = (of: readonly { n: number }[]): number => exact(of.reduce((s, x) => s + x.n, 0));
  if (counts === 'sum') {
    const of = figures.filter((e) => e.day >= first && e.day <= last);
    return { n: sum(of), day: newest(of) };
  }
  if (isSeries(c)) {
    const [latest] = figures.filter((e) => e.day <= last).sort((a, b) => b.day - a.day || b.at - a.at);
    return latest === undefined ? { n: 0, day: null } : { n: latest.n, day: newest([latest]) };
  }
  // Accounts and the like: together they are what there is, and each was last looked at when its row was written.
  return { n: sum(figures), day: newest(figures.map((e) => ({ day: Math.max(e.written, e.day) }))) };
}

/** Where an aim stands on a day. Nothing of it is kept, so a row that is put right is right here too. */
export function stateOf(
  r: Reader,
  c: Collection,
  keepers: Pick<Keepers, 'ifThere'>,
  what: What,
  today: string,
): State {
  const span = spanOn(what, today);
  const { since, from, start, until } = span;
  const to = until !== undefined && until < today ? until : today;
  const { n: level, day } = levelOf(r, c, keepers, what, { since, to });
  const whole = Math.abs(what.goal.n - start);
  const done = what.goal.n >= start ? level - start : start - level;
  // Without a figure there is no level at all.
  const isReached = !(what.counts === 'now' && day === null) && exact(done - whole) >= 0;
  const state = { ...span, level, isReached, isOver: until !== undefined && until < today };
  if (until === undefined || today < from) return { ...state, isBehind: false, isOnCourse: true };
  // Of a level that nobody has written down since, only the day of the newest figure can be judged.
  const at = what.counts === 'now' && (day ?? from) < to ? (day ?? from) : to;
  const part = Math.min(
    1,
    Math.max(0, daysTo(from, at) + (state.isOver ? 1 : 0)) / (daysTo(from, until) + 1),
  );
  const isCount = what.counts === 'entries';
  const due = isCount ? Math.floor(whole * part) : exact(whole * part);
  const allowed = Math.max(isCount ? 1 : 0, whole * ALLOWED);
  return {
    ...state,
    due: exact(what.goal.n >= start ? start + due : start - due),
    isBehind: !isReached && exact(due - done) > allowed,
    isOnCourse: done >= due,
  };
}
