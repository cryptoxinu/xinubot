import type { DigestItem } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { atRest } from '../trackers/at-rest.ts';
import { collectionsIn } from '../trackers/rows.ts';
import type { Collection } from '../trackers/types.ts';
import { isLog, isShipped, nameOf } from './entry.ts';
import {
  type Entry,
  type Figure,
  type Measured,
  dayFrom,
  dayNumber,
  entriesOf,
  figureOf,
  figureWords,
  measuredBy,
} from './series.ts';

const SUNDAY = 7;
const WEEK = 7;
/** The weeks before that one is held against. */
const WEEKS_BEFORE = 4;
const LEAST_ROWS = 8;
/** So many days one after the other are a run whose end is worth a line. */
const LEAST_RUN = 5;
/** A fifth, with room for how a computer divides. */
const LEAST_CHANGE = 0.2 - 1e-9;
const WEEKDAYS = 'Monday Tuesday Wednesday Thursday Friday Saturday Sunday'.split(' ');

/** The seven days before a Sunday: `from` is the first, `to` the Sunday itself. */
interface Week {
  from: number;
  to: number;
}

/**
 * What a week has shown (rule 58): at most one line for a tracker, for the morning card of a Sunday. It is worked out when
 * the card is made, and nothing else ever hears of it.
 */
export function weeklyLines(r: Reader, space: string, now: number): DigestItem[] {
  const to = dayNumber(dayOf(now, ownerZone(r)).name);
  if (dayFrom(to).dayOfWeek !== SUNDAY) return [];
  const resting = atRest(r, space);
  // Money has figures of its own, for each month and each budget.
  const logs = collectionsIn(r, space).filter(
    (c) => isLog(c.schema) && !isShipped(c.slug) && !resting.has(c.slug),
  );
  return logs.flatMap((c) => {
    const summary = lineOf(c, entriesOf(r, c), { from: to - WEEK, to });
    if (summary === null) return [];
    return [
      {
        ...{ id: `week:${c.slug}`, title: nameOf(c.slug), summary },
        ...{
          source: { kind: 'tracker', ref: `${c.space}/${c.slug}` },
          asksOwner: false,
          actions: ['dismiss'],
        },
      },
    ];
  });
}

/** A best, else the end of a run of days, else a change of a fifth. Null: nothing worth a word. */
export function lineOf(c: Collection, all: readonly Entry[], week: Week): string | null {
  if (all.length < LEAST_ROWS) return null;
  const entries = all.filter((e) => e.day < week.to);
  const by = measuredBy(c);
  return (
    (by === null ? null : best(entries, by, week)) ?? brokenRun(entries, week) ?? change(entries, by, week)
  );
}

const weekday = (day: number): string => WEEKDAYS[dayFrom(day).dayOfWeek - 1] ?? '';
const isOneCurrency = (figures: readonly Figure[]): boolean =>
  new Set(figures.map((f) => f.currency)).size <= 1;

/** Only of what adds up: whether a high weight is a good one, no code can say. */
function best(entries: readonly Entry[], by: Measured, { from }: Week): string | null {
  if (!by.adds) return null;
  const all = entries.flatMap((e) => {
    const figure = figureOf(e, by);
    return figure === null ? [] : [{ day: e.day, figure }];
  });
  const [before, now] = [all.filter((x) => x.day < from), all.filter((x) => x.day >= from)];
  if (before.length < LEAST_ROWS - 1 || !isOneCurrency(all.map((x) => x.figure))) return null;
  const [top] = now.toSorted((a, b) => b.figure.n - a.figure.n || a.day - b.day);
  if (top === undefined || before.some((x) => x.figure.n >= top.figure.n)) return null;
  return `The most so far: ${figureWords(top.figure, by)} on ${weekday(top.day)}.`;
}

function brokenRun(entries: readonly Entry[], { from, to }: Week): string | null {
  const days = new Set(entries.map((e) => e.day));
  // The first day without one has to lie in this week, or the line would come again.
  for (let gap = to - 1; gap >= from; gap--) {
    if (days.has(gap)) continue;
    let run = 0;
    while (days.has(gap - 1 - run)) run++;
    if (run >= LEAST_RUN) return `${run} days in a row, up to ${weekday(gap - 1)}.`;
  }
  return null;
}

function change(entries: readonly Entry[], by: Measured | null, { from }: Week): string | null {
  const start = from - WEEKS_BEFORE * WEEK;
  if (!entries.some((e) => e.day <= start)) return null;
  const now = entries.filter((e) => e.day >= from);
  const before = entries.filter((e) => e.day >= start && e.day < from);
  const figures = (of: readonly Entry[]): Figure[] =>
    by === null ? [] : of.flatMap((e) => figureOf(e, by) ?? []);
  const [a, b] = [figures(now), figures(before)];
  const sum = (of: readonly Figure[]): number => of.reduce((n, f) => n + f.n, 0);
  const currency = b[0]?.currency;
  const words = (n: number): string =>
    figureWords({ n, ...(currency === undefined ? {} : { currency }) }, by ?? {});
  if (by !== null && b.length > 0 && isOneCurrency([...a, ...b])) {
    if (by.adds) return against(sum(a), sum(b) / WEEKS_BEFORE, words, 'less');
    // A number that nobody can add up is held against what it was in the middle, when its unit is known.
    if (by.unit !== undefined)
      return a.length === 0
        ? null
        : against(sum(a) / a.length, sum(b) / b.length, (n) => `${words(n)} on average`, 'less');
  }
  const entriesWords = (n: number): string => {
    const rounded = Math.round(n * 10) / 10;
    return `${rounded} ${rounded === 1 ? 'entry' : 'entries'}`;
  };
  return against(now.length, before.length / WEEKS_BEFORE, entriesWords, 'fewer');
}
function against(now: number, usual: number, words: (n: number) => string, fewer: string): string | null {
  if (usual <= 0) return null;
  const by = (now - usual) / usual;
  if (Math.abs(by) < LEAST_CHANGE) return null;
  if (now === 0) return `Nothing this week, after ${words(usual)} a week in the four weeks before.`;
  return `${words(now)}, ${Math.round(Math.abs(by) * 100)}% ${by > 0 ? 'more' : fewer} than in the four weeks before.`;
}
