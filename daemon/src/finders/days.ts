import names from '../../../shared/grammar/names.json' with { type: 'json' };

// Days that stand in a text, in digits or by the names of weekdays and months. A day that
// can be read in two ways is none: nobody is told of a bill for the wrong month.

export interface DayAt {
  day: string;
  /** Where it stands. */
  from: number;
  to: number;
}
const MONTHS: Readonly<Record<string, number>> = names.en.months;
const WEEKDAYS: Readonly<Record<string, number>> = names.en.weekdays;
const oneOf = (all: Readonly<Record<string, number>>, more: (name: string) => boolean = () => true): string =>
  Object.keys(all)
    .filter(more)
    .sort((a, b) => b.length - a.length)
    .join('|');
const MONTH = `(?:${oneOf(MONTHS)})`;
/** Of the short forms of the weekdays "sun" and "sat" are words of their own. */
const WEEKDAY = `(?:${oneOf(WEEKDAYS, (n) => n.length > 4)})`;
const NEAR: Readonly<Record<string, number>> = {
  ...{ today: 0, tonight: 0, tomorrow: 1, 'day after tomorrow': 2 },
};
const YEAR = '(?:,? ?(?<y>\\d{4})(?!\\d))?';
const FORMS: readonly RegExp[] = [
  /(?<![\d-])(?<y>\d{4})-(?<m>\d{2})-(?<d>\d{2})(?![\d-])/gu,
  /(?<![\d.])(?<d>\d{1,2})\.\s?(?<m>\d{1,2})\.(?:\s?(?<y>\d{4}|\d{2}))?(?![\d.]?\d)/gu,
  /(?<![\d/-])(?<a>\d{1,2})\/(?<b>\d{1,2})\/(?<y>\d{4}|\d{2})(?![\d/-])/gu,
  new RegExp(
    `(?<!\\d)(?<d>\\d{1,2})(?:st|nd|rd|th|\\.)? ?(?:of )?(?<name>${MONTH})(?!\\p{L})\\.?${YEAR}`,
    'giu',
  ),
  new RegExp(`(?<!\\p{L})(?<name>${MONTH})\\.? (?<d>\\d{1,2})(?:st|nd|rd|th)?(?![\\d.:])${YEAR}`, 'giu'),
];
const WORDS = new RegExp(
  `(?<!\\p{L})(?:(?<near>${oneOf(NEAR)})|(?<next>next )?(?<week>${WEEKDAY}))(?!\\p{L})`,
  'giu',
);
const IN = /(?<!\p{L})(?:in|within)(?: the next)? (?<n>\d{1,3}) (?<unit>days?|weeks?)(?!\p{L})/giu;
/** Its last day of work, and of a month its last day. */
const END = /(?<!\p{L})(?:(?:the )?end of (?:the |this )?(?<of>week|month)|(?<next>next week))(?!\p{L})/giu;

const FURTHEST_DAYS = 2 * 365;
const made = (year: number, month: number, day: number): Temporal.PlainDate | null => {
  try {
    return Temporal.PlainDate.from({ year, month, day }, { overflow: 'reject' });
  } catch {
    return null;
  }
};

/** Every day that a text names, in the order in which they stand there, no further off than two years. */
export function daysIn(text: string, today: string): DayAt[] {
  const now = Temporal.PlainDate.from(today);
  const found: DayAt[] = [];
  const add = (day: Temporal.PlainDate | null, m: RegExpMatchArray): void => {
    if (day === null || Math.abs(now.until(day, { largestUnit: 'day' }).days) > FURTHEST_DAYS) return;
    const from = m.index ?? 0;
    if (found.some((x) => from < x.to && from + m[0].length > x.from)) return;
    found.push({ day: day.toString(), from, to: from + m[0].length });
  };
  for (const form of FORMS)
    for (const m of text.matchAll(form)) {
      const g = m.groups ?? {};
      const year = g['y'] === undefined ? null : g['y'].length === 2 ? 2000 + Number(g['y']) : Number(g['y']);
      let [month, day] = [
        g['name'] === undefined ? Number(g['m']) : (MONTHS[g['name'].toLowerCase()] ?? 0),
        Number(g['d']),
      ];
      if (g['a'] !== undefined) {
        const [a, b] = [Number(g['a']), Number(g['b'])];
        // 03/04 is a day in March and one in April.
        if (a <= 12 && b <= 12 && a !== b) continue;
        [month, day] = a > 12 ? [b, a] : [a, b];
      }
      if (year !== null) add(made(year, month, day), m);
      else {
        // Without a year it is the nearest one: a bill of last week is not one of next year.
        const near = [now.year - 1, now.year, now.year + 1]
          .flatMap((y) => made(y, month, day) ?? [])
          .sort((x, y) => Math.abs(now.until(x).total('day')) - Math.abs(now.until(y).total('day')));
        add(near[0] ?? null, m);
      }
    }
  for (const m of text.matchAll(WORDS)) {
    const g = m.groups ?? {};
    if (g['near'] !== undefined) add(now.add({ days: NEAR[g['near'].toLowerCase()] ?? 0 }), m);
    else {
      const ahead = ((WEEKDAYS[(g['week'] ?? '').toLowerCase()] ?? 0) - now.dayOfWeek + 7) % 7;
      add(now.add({ days: g['next'] === undefined ? ahead : ahead || 7 }), m);
    }
  }
  for (const m of text.matchAll(END)) {
    const friday = now.add({ days: (5 - now.dayOfWeek + 7) % 7 });
    if (m.groups?.['next'] !== undefined) add(now.add({ days: 8 - now.dayOfWeek }).add({ days: 4 }), m);
    else add(/^m/i.test(m.groups?.['of'] ?? '') ? now.with({ day: now.daysInMonth }) : friday, m);
  }
  for (const m of text.matchAll(IN)) {
    const isWeeks = /^w/i.test(m.groups?.['unit'] ?? '');
    add(now.add({ days: Number(m.groups?.['n']) * (isWeeks ? 7 : 1) }), m);
  }
  return found.sort((a, b) => a.from - b.from);
}
/** The one day that a text names. Of two, nobody can tell which is meant. */
export function oneDay(text: string, today: string): string | null {
  const [one, ...more] = new Set(daysIn(text, today).map((x) => x.day));
  return one === undefined || more.length > 0 ? null : one;
}
