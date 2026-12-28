import { SMALL, isKnownUnit } from './tables.ts';
import { type Token, tokensOf } from './tokens.ts';

/*
 * What of a sentence can be a figure of something that happened. A time of day or a date is no such figure, and what is
 * still to come has not happened: "tomorrow at 9" is a reminder or a talk about a plan, and no row of a tracker.
 */

const words = (list: string): string => `(?:${list.trim().replaceAll(/\s+/g, '|')})`;
const HOURS = words([...SMALL].flatMap(([w, n]) => (n <= 24 ? [w] : [])).join(' '));
const MONTH =
  words(`jan(?:uary|uar)? feb(?:ruary|ruar)? mar(?:ch)? märz apr(?:il)? may mai june? juni? july? juli?
  aug(?:ust)? sep(?:t|tember)? o[ck]t(?:ober)? nov(?:ember)? de[cz](?:ember)?`);
const whole = (pattern: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'giu');
const DATES: readonly RegExp[] = [
  whole('\\d{4}-\\d{2}-\\d{2}'),
  whole('\\d{1,2}[./]\\d{1,2}[./](?:\\d{2}|\\d{4})'),
  whole(`(?:\\d{1,2}(?:st|nd|rd|th|\\.)? (?:of )?${MONTH}|${MONTH} \\d{1,2}(?:st|nd|rd|th)?)(?:,? \\d{4})?`),
  whole("\\d{1,2}(?::\\d{2})? ?(?:am|pm|a\\.m\\.|p\\.m\\.|uhr|o['’]clock)"),
  whole('(?:[01]?\\d|2[0-4]):[0-5]\\d'),
];
/** "At nine". With a unit behind it, as in "at 10 km", it is a figure. */
const AT = new RegExp(
  `(?<!\\p{L})(?:at|around|by|until|till|before|um|gegen|bis|ab|vor) (?:[01]?\\d|2[0-4]|${HOURS})(?![\\p{L}\\p{N}%°€$£]|[.,:]\\d)(?<next> ?[\\p{L}%°€$£]*)`,
  'giu',
);
const timesOut = (said: string): string =>
  said.replaceAll(AT, (all, next: string) =>
    isKnownUnit(next.trim()) || /[€$£]/.test(next) ? all : ` ${next}`,
  );
/** Something that is still to come. */
const AHEAD =
  /(?<!\p{L})(?:tomorrow|tonight|later|soon|next (?:week|month|year|time|\p{L}+day)|will|won['’]t|shall|\p{L}+['’]ll|(?:am|is|are|['’](?:m|s|re)) (?:going|about) to|gonna|let['’]?s|(?:have|has|need|want|plan)s? to|übermorgen|(?:bis|ab|für) morgen|morgen (?:um|früh|abend|mittag|nachmittag)|nächste[nmrs]?|später|bald|werden?|wird|muss|will|soll)(?!\p{L})/iu;

export const isAhead = (said: string): boolean => AHEAD.test(said);

/** "The last one", "no one": there it counts nothing. */
const isCount = (all: readonly Token[], i: number): boolean =>
  !['one', 'eins'].includes(all[i]?.word ?? '') ||
  (all[i + 1]?.kind === 'word' &&
    !/^(?:of|von)$/.test(all[i + 1]?.word ?? '') &&
    !/^(?:the|this|that|no|any|every|some|which|last|next|other|another)$/.test(all[i - 1]?.word ?? ''));

/** Whether it names a number that is neither a time of day nor a date. */
export function namesFigure(said: string): boolean {
  const all = tokensOf(timesOut(DATES.reduce((text, date) => text.replaceAll(date, ' '), said)));
  return all.some((t, i) => t.kind === 'number' || (SMALL.has(t.word) && isCount(all, i)));
}
