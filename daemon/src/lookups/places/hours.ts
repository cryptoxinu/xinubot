/**
 * Opening hours as OpenStreetMap writes them (`Mo-Fr 08:00-18:00; Sa 09:00-13:00; PH off`), read by a part of that
 * grammar that leaves no doubt. Whatever is not in this part gives null, and the hours are shown as they are written and
 * nobody says "open": sunrise, weeks, school holidays, remarks, an open end and "by appointment" are all left alone.
 */

/** From and to in minutes after midnight. Past midnight `to` is above 1440. */
export type Span = readonly [from: number, to: number];
interface Rule {
  /** After a comma: beside what stands before it. Else it takes its place on every day that it names. */
  adds: boolean;
  /** 1 to 12. Null: the whole year. */
  months: ReadonlySet<number> | null;
  /** 1 is Monday. Null: every day. */
  days: ReadonlySet<number> | null;
  /** `only`: it names public holidays and no day of the week. */
  holidays: 'no' | 'also' | 'only';
  spans: readonly Span[];
}
export type Rules = readonly Rule[];

const DAY = 1440;
const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MOST_TEXT = 255;

/** `Mo-We,Fr` as numbers from 1, also over the end: `Sa-Mo`. */
function setOf(text: string, names: readonly string[]): Set<number> | null {
  const found = new Set<number>();
  for (const part of text.split(',')) {
    const ends = part.split('-').map((x) => names.indexOf(x) + 1);
    const [from = 0, to = from] = ends;
    if (ends.length > 2 || from === 0 || to === 0) return null;
    for (let n = from; ; n = (n % names.length) + 1) {
      found.add(n);
      if (n === to) break;
    }
  }
  return found;
}
function spansOf(text: string): Span[] | null {
  const spans: Span[] = [];
  for (const part of text.split(',')) {
    const m = /^(\d{1,2}):(\d\d)-(\d{1,2}):(\d\d)$/.exec(part);
    if (m === null) return null;
    const [h1 = 0, m1 = 0, h2 = 0, m2 = 0] = m.slice(1).map(Number);
    if (h1 > 24 || h2 > 48 || m1 > 59 || m2 > 59) return null;
    const [from, to] = [h1 * 60 + m1, h2 * 60 + m2];
    if (from >= DAY || to > 2 * DAY) return null;
    spans.push([from, to <= from ? to + DAY : to]);
  }
  return spans;
}

const NAME = String.raw`(?:${DAYS.join('|')}|PH)`;
const RANGE = String.raw`${NAME}(?:-${NAME})?`;
const MONTH = String.raw`(?:${MONTHS.join('|')})`;
const RULE = new RegExp(
  String.raw`^(?:(?<months>${MONTH}(?:-${MONTH})?(?:,${MONTH}(?:-${MONTH})?)*):? ?)?(?:(?<days>${RANGE}(?:,${RANGE})*):? ?)?(?<when>24/7|off|closed|[\d:,-]+)$`,
);

function ruleOf(text: string, adds: boolean): Rule | null {
  const { months, days, when = '' } = RULE.exec(text)?.groups ?? {};
  if (when === '') return null;
  const names = days?.split(',') ?? [];
  const week = names.filter((n) => n !== 'PH');
  if (week.some((n) => n.includes('PH'))) return null;
  const inMonths = months === undefined ? null : setOf(months, MONTHS);
  const onDays = week.length === 0 ? null : setOf(week.join(','), DAYS);
  if ((months !== undefined && inMonths === null) || (week.length > 0 && onDays === null)) return null;
  const always = when === '24/7';
  const spans = always ? [[0, DAY] as const] : when === 'off' || when === 'closed' ? [] : spansOf(when);
  if (spans === null) return null;
  const holidays =
    week.length < names.length ? (week.length === 0 ? 'only' : 'also') : always ? 'also' : 'no';
  return { adds, months: inMonths, days: onDays, holidays, spans };
}

/** Null: not all of it is understood, so nothing of it is used. */
export function rulesOf(text: string): Rules | null {
  if (text.length > MOST_TEXT) return null;
  const plain = text
    .trim()
    .replaceAll(/[–—]/g, '-')
    .replaceAll(/\s+/g, ' ')
    .replaceAll(/ ?([,;-]) ?/g, '$1');
  const parts = plain.split(';').filter((p) => p !== '');
  const rules = parts.flatMap((part) =>
    // A comma behind a time and before a day begins one more rule; any other one stands in a list.
    part.split(/(?<=\d|off|closed),(?=[A-Z])/).map((x, i) => ruleOf(x.trim(), i > 0)),
  );
  return rules.length === 0 || rules.includes(null) ? null : (rules as Rule[]);
}

/** Holidays of so many countries that hours written for a day of the week prove nothing on them. */
const isWidelyHeld = (d: Temporal.PlainDate): boolean =>
  (d.month === 12 && d.day === 25) || (d.month === 1 && d.day === 1);

function spansOn(rules: Rules, d: Temporal.PlainDate, asHoliday: boolean): Span[] {
  let spans: Span[] = [];
  for (const r of rules) {
    if (r.months?.has(d.month) === false) continue;
    const onWeek = r.holidays !== 'only' && r.days?.has(d.dayOfWeek) !== false;
    if (!(asHoliday && r.holidays !== 'no') && !onWeek) continue;
    // Each rule that names a day takes the place of those before it.
    spans = r.adds ? [...spans, ...r.spans] : [...r.spans];
  }
  return spans.toSorted((a, b) => a[0] - b[0]);
}

export interface OpenNow {
  state: 'open' | 'closed' | 'unknown';
  /** `holiday`: the hours are those of an ordinary day, and this is none in many countries. */
  why?: 'holiday' | 'not_understood' | 'no_hours' | 'zone';
  /** Of an open place: when it closes, in minutes after midnight, and on which day. `always`: it does not. */
  until?: { minutes: number; inDays: number } | 'always';
  /** Of a closed one: when it opens again, within a week. */
  opens?: { minutes: number; inDays: number };
  /** The hours of that day. */
  today: Span[];
}

const LOOKS_AHEAD = 7;

/** How a place stands at this time by its own clock. */
export function openAt(rules: Rules, at: Temporal.PlainDateTime): OpenNow {
  const date = at.toPlainDate();
  const now = at.hour * 60 + at.minute;
  /** Of the day before, too, whose last hours may reach into this one. */
  const all = (asHoliday: boolean): Span[] =>
    Array.from({ length: LOOKS_AHEAD + 2 }, (_, i) => i - 1).flatMap((n) => {
      const day = date.add({ days: n });
      const spans = spansOn(rules, day, asHoliday && isWidelyHeld(day));
      return spans.map(([from, to]): Span => [from + n * DAY, to + n * DAY]);
    });
  const read = (asHoliday: boolean): OpenNow => stateIn(all(asHoliday), now, spansOn(rules, date, false));
  const usual = read(false);
  const held = rules.some((r) => r.holidays !== 'no') ? read(true) : null;
  if (!isWidelyHeld(date)) return withoutDoubt(usual, held, date);
  const unknown: OpenNow = { state: 'unknown', why: 'holiday', today: usual.today };
  // Nobody here knows whether this country keeps the day. What is so either way is true.
  const isSure = held === null ? usual.state === 'closed' : held.state === usual.state;
  return isSure ? withoutDoubt(usual, held, date) : unknown;
}

/** Says nothing of an hour of opening that lies on such a holiday, unless the hours of holidays say the same. */
function withoutDoubt(usual: OpenNow, held: OpenNow | null, date: Temporal.PlainDate): OpenNow {
  const { opens, ...rest } = usual;
  if (opens === undefined || !isWidelyHeld(date.add({ days: opens.inDays }))) return usual;
  const isSame = held?.opens?.inDays === opens.inDays && held.opens.minutes === opens.minutes;
  return isSame ? usual : rest;
}

function stateIn(spans: readonly Span[], now: number, today: Span[]): OpenNow {
  const atMinute = (n: number): { minutes: number; inDays: number } => ({
    ...{ minutes: ((n % DAY) + DAY) % DAY, inDays: Math.floor(n / DAY) },
  });
  let end = now;
  // One that ends when the next one begins goes on.
  for (const [from, to] of spans.toSorted((a, b) => a[0] - b[0])) if (from <= end && to > end) end = to;
  if (end > now) return { state: 'open', until: end >= LOOKS_AHEAD * DAY ? 'always' : atMinute(end), today };
  const next = spans.map(([from]) => from).filter((from) => from > now);
  return { state: 'closed', ...(next.length === 0 ? {} : { opens: atMinute(Math.min(...next)) }), today };
}
