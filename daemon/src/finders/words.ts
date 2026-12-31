import type { NoticedChoice, NoticedKind } from '@xinu/proto';

/** How the items of a digest and the rows of Today name what was noticed. */
export const FIND = 'find';

/**
 * What the owner can do with each kind: two on the card and the rest behind it. None of them sends, pays, deletes or tells
 * anybody anything: a draft waits for the owner's own Send.
 */
interface Offers {
  choices: readonly NoticedChoice[];
  extra: readonly NoticedChoice[];
}
const REMIND: NoticedChoice = { act: 'remind', label: 'Remind me' };
export const OFFERS: Readonly<Record<NoticedKind, Offers>> = {
  promise: {
    choices: [
      { act: 'draft', label: 'Draft it' },
      { act: 'done', label: 'Done' },
    ],
    extra: [REMIND, { act: 'hold', label: 'Hold two hours for it' }],
  },
  waits_for_you: {
    choices: [
      { act: 'draft', label: 'Draft an answer' },
      { act: 'done', label: 'Answered elsewhere' },
    ],
    extra: [REMIND],
  },
  no_answer: {
    choices: [
      { act: 'draft', label: 'Draft a nudge' },
      { act: 'done', label: 'Let it be' },
    ],
    extra: [],
  },
  bill: { choices: [REMIND, { act: 'done', label: 'Paid' }], extra: [] },
  renewal: {
    choices: [
      { act: 'remind', label: 'Remind me to cancel' },
      { act: 'done', label: 'Keep' },
    ],
    extra: [],
  },
  delivery: { choices: [{ act: 'done', label: 'It is here' }], extra: [] },
  birthday: { choices: [REMIND, { act: 'done', label: 'Skip this year' }], extra: [] },
  expiry: { choices: [REMIND, { act: 'done', label: 'Renewed' }], extra: [] },
  conflict: { choices: [{ act: 'done', label: 'Keep both' }], extra: [REMIND] },
  change: { choices: [{ act: 'done', label: 'Got it' }], extra: [] },
  repeat: {
    choices: [
      { act: 'remind', label: 'Make it repeat' },
      { act: 'done', label: 'Never suggest this' },
    ],
    extra: [],
  },
  travel: { choices: [{ act: 'done', label: 'Got it' }], extra: [] },
  prepare: { choices: [{ act: 'done', label: 'I am ready' }], extra: [] },
  meeting: { choices: [{ act: 'done', label: 'I am ready' }], extra: [] },
};

const at = (day: string): Temporal.PlainDate => Temporal.PlainDate.from(day);
/** `Friday, 5 March`, with the year when it is another one. */
export function dayWords(day: string, today: string): string {
  const d = at(day);
  return d.toLocaleString('en-GB', {
    ...{ weekday: 'long', day: 'numeric', month: 'long' },
    ...(d.year === at(today).year ? {} : { year: 'numeric' }),
  });
}
export const plusDays = (day: string, days: number): string => at(day).add({ days }).toString();
/** So many days on which people work, by the week alone: nobody here knows the owner's holidays. */
export function plusWorkingDays(day: string, days: number): string {
  let d = at(day);
  for (let left = days; left > 0;) {
    d = d.add({ days: 1 });
    if (d.dayOfWeek < 6) left--;
  }
  return d.toString();
}
export const daysApart = (from: string, to: string): number =>
  at(from).until(at(to), { largestUnit: 'day' }).days;
/** A time on a day as the owner's clock shows it. */
export const clockAt = (day: string, hour: number, zone: string): number =>
  at(day).toZonedDateTime({ timeZone: zone, plainTime: { hour } }).epochMilliseconds;
/** The hour at which a day begins for what is told of it. */
export const MORNING = 8;
