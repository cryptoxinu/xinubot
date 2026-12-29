import { nameOf } from '../../capture/entry.ts';
import { type Figure, figureWords, measuredBy } from '../../capture/series.ts';
import { digitsOf } from '../values.ts';
import type { Collection } from '../types.ts';
import { daysTo, fullDay, timeWords } from './days.ts';
import type { State, What } from './types.ts';

/** From so much on no reader wants to know what stands behind the point. */
const ROUND_FROM = 10;

/** "Workouts, run". Of what the rows are chosen by only an option of the tracker is said: any other text can be anybody's. */
export function labelOf(c: Collection, { where }: Pick<What, 'where'>): string {
  const chosen = where.flatMap(({ field, op, value }) =>
    op === 'eq' &&
    typeof value === 'string' &&
    c.schema.fields.some((f) => f.name === field && f.type === 'select')
      ? [value]
      : [],
  );
  return [nameOf(c.slug), ...chosen].join(', ');
}

/** What the figure of an aim is counted in. Rows are counted by themselves. */
export const figureUnit = (
  c: Collection,
  { counts, field }: Pick<What, 'counts' | 'field'>,
): string | undefined => (counts === 'entries' ? undefined : measuredBy(c, field)?.unit);

const wordsIn = (c: Collection, what: What, n: number): string => {
  const { currency } = what.goal;
  const figure: Figure = { n, ...(currency === undefined ? {} : { currency }) };
  if (what.counts === 'entries') return String(n);
  const unit = figureUnit(c, what);
  return figureWords(figure, unit === undefined ? {} : { unit });
};
const plain = (c: Collection, what: What, n: number): string => {
  const { currency } = what.goal;
  const step = currency === undefined ? 1 : 10 ** digitsOf(currency);
  return wordsIn(c, what, Math.abs(n) >= ROUND_FROM * step ? Math.round(n / step) * step : n);
};

/** "20 this year", "75 kg by 30 June". */
export function goalWords(c: Collection, what: What, today: string): string {
  return [wordsIn(c, what, what.goal.n), timeWords(what, today)].filter((x) => x !== '').join(' ');
}
/** "6 of 20 this year", "78 kg, and the aim is 75 kg by 30 June". */
export function standWords(c: Collection, what: What, { level }: State, today: string): string {
  const goal = goalWords(c, what, today);
  return what.counts === 'now'
    ? `${wordsIn(c, what, level)}, and the aim is ${goal}`
    : `${wordsIn(c, what, level)} of ${goal}`;
}

const left = (until: string, today: string): string => {
  const days = daysTo(today, until) + 1;
  return days === 1 ? 'This is the last day.' : `${days} days are left.`;
};
/** What is said of where it is, without the figures. */
export function courseWords(c: Collection, what: What, s: State): string {
  if (s.isReached) return 'Reached';
  if (s.isOver) return 'Its time is over';
  if (s.due === undefined) return '';
  return s.isBehind ? `Behind: ${plain(c, what, s.due)} would be on course` : 'On course';
}

export const behindText = (c: Collection, what: What, s: State, today: string): string =>
  [
    `${labelOf(c, what)}: ${standWords(c, what, s, today)}.`,
    `On course would be ${plain(c, what, s.due ?? 0)} by now.`,
    ...(s.until === undefined ? [] : [left(s.until, today)]),
  ].join(' ');
export const reachedText = (c: Collection, what: What, s: State, today: string): string =>
  `Reached. ${labelOf(c, what)}: ${standWords(c, what, s, today)}.`;
/** `day`: the last one of its time, so that "this year" is that year. */
export const overText = (c: Collection, what: What, s: State, day: string): string =>
  `${labelOf(c, what)}: ${wordsIn(c, what, s.level)}${what.counts === 'now' ? ', and the aim was ' : ' of '}${wordsIn(c, what, what.goal.n)}. ${what.every === undefined ? `Its time ended on ${fullDay(day)}` : `That was the ${what.every} up to ${fullDay(day)}`}.`;

const HEARD = 'You hear of it only when it falls behind or is reached.';
const HEARD_ONCE = 'You hear of it when it is reached.';
/** `was`: the aim before a change of it. */
export function setText(c: Collection, what: What, s: State, today: string, was: What | null): string {
  const goal = goalWords(c, what, today);
  const before = was === null ? '' : goalWords(c, was, today);
  const isFromNow = what.counts !== 'now' && what.since === today && what.every === undefined;
  return [
    was === null
      ? `An aim: ${labelOf(c, what)}, ${goal}.`
      : `${labelOf(c, what)}: the aim is ${goal} now${before === goal ? '' : `. It was ${before}`}.`,
    what.counts === 'now'
      ? `It stands at ${wordsIn(c, what, s.level)}.`
      : isFromNow
        ? 'It counts from today.'
        : `${wordsIn(c, what, s.level)} so far.`,
    s.until === undefined ? HEARD_ONCE : HEARD,
  ].join(' ');
}
export const droppedText = (c: Collection, what: What, today: string): string =>
  `${labelOf(c, what)}, ${goalWords(c, what, today)}: this is no aim any more.`;
