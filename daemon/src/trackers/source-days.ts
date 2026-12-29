import { dateText, monthOf } from '../documents/dates.ts';

const DAY_MS = 86_400_000;
const WEEK = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** Words that give a day by themselves. */
const NEAR = /\b(?:today|tonight|yesterday|tomorrow)\b/i;

const IN_DIGITS = /(?<!\d)(\d{1,4}([./-])\d{1,2}\2\d{1,4})(T\d{2}:\d{2})?(?!\d)/g;
const DAY_FIRST = /(?<!\d)(\d{1,2})(?:st|nd|rd|th)?\.?[ -](?:of )?(\p{L}{3,9})\b\.?(?:,?[ -](\d{4}))?/gu;
const MONTH_FIRST = /(?<!\p{L})(\p{L}{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?(?![\d:])(?:,? (\d{4}))?/gu;

/** Whether a text gives this day in any form: with digits, by the name of the month, or as a day of the week. */
export function givesDay(text: string, day: string): boolean {
  const at = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(at)) return false;
  const [year = 0, month = 0, date = 0] = day.split('-').map(Number);
  const isIt = (m: number, d: string | undefined, y: string | undefined): boolean =>
    m === month && Number(d) === date && (y === undefined || Number(y) === year);
  for (const [, digits = '', , time] of text.matchAll(IN_DIGITS))
    for (const x of Object.values(dateText(digits)?.days ?? {})) {
      // A moment with a time can be the day before or after where the owner is.
      if (x === day || (time !== undefined && Math.abs(Date.parse(`${x}T00:00:00Z`) - at) <= DAY_MS))
        return true;
    }
  for (const [, d, name = '', y] of text.matchAll(DAY_FIRST)) if (isIt(monthOf(name), d, y)) return true;
  for (const [, name = '', d, y] of text.matchAll(MONTH_FIRST)) if (isIt(monthOf(name), d, y)) return true;
  const weekday = WEEK[new Date(at).getUTCDay()] ?? '';
  return NEAR.test(text) || new RegExp(`\\b${weekday}\\b`, 'i').test(text);
}
