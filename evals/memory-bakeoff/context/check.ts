/**
 * Reads a finished answer against the facts in force, in code, before it goes out. An answer that states a closed value
 * of somebody it names, and not the value in force, is held back once and the model is given the current fact.
 */
export interface Closed {
  subject: string;
  /** Other names of the subject. */
  names: string[];
  old: string;
  now: string;
  since: string;
}
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
/** Lower case, dates as `m-d`, numbers without separators, no punctuation. */
export function plain(s: string): string {
  return ` ${s
    .toLowerCase()
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, __, m: string, d: string) => `${Number(m)}m${Number(d)}`)
    .replace(
      new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MONTHS.join('|')})\\b`, 'g'),
      (_, d: string, m: string) => `${MONTHS.indexOf(m) + 1}m${Number(d)}`,
    )
    .replace(
      new RegExp(`\\b(${MONTHS.join('|')}) (\\d{1,2})(?:st|nd|rd|th)?\\b`, 'g'),
      (_, m: string, d: string) => `${MONTHS.indexOf(m) + 1}m${Number(d)}`,
    )
    .replace(/(\d)[,.\s](?=\d{3}\b)/g, '$1')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;
}
/** Words that show that the answer means the past or the change itself. */
const PAST =
  / (was|were|used to|until|before|formerly|previously|no longer|not|instead of|old|earlier|former|changed|moved|switched) /;

export function contradicts(answer: string, closed: readonly Closed[]): Closed[] {
  const whole = plain(answer);
  const sentences = answer.split(/(?<=[.!?])\s+/).map(plain);
  return closed.filter((c) => {
    if (![c.subject, ...c.names].some((n) => whole.includes(plain(n)))) return false;
    const now = plain(c.now);
    return sentences.some((s) => s.includes(plain(c.old)) && !whole.includes(now) && !PAST.test(s));
  });
}
