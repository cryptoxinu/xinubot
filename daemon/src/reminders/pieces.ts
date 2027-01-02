import type { DayPart } from './form.ts';
import { PARTS } from './form.ts';
import { EN, NAMES, type Token, endsOf, longestOf } from './words.ts';

/** A time on the clock as it was said. With no `half` and no `is24` it is a bare hour (R-495). */
export interface Clock {
  hour: number;
  minute: number;
  half?: 'am' | 'pm';
  /** The form of the 24-hour clock, which is taken as it stands. */
  is24?: true;
}
/** A day as it was said, before anybody knows which date it is. */
export type Day =
  | { is: 'ahead'; days: number }
  | { is: 'weekday'; weekday: number; next?: true }
  /** `weekday`: named beside the date, which has to fall on it. */
  | { is: 'date'; day: number; month?: number; year?: number; weekday?: number };
/** What repeats, without its time. The names are those of the calendar standard. */
export interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval?: number;
  byDay?: string[];
  byMonthDay?: number;
  byMonth?: number;
  bySetPos?: number;
}
export type Except = { byDay: string[] } | { holidays: true } | { day: Day };

/** All that one sentence says about when. Each stands in it once. */
export interface Said {
  clock?: Clock;
  part?: DayPart;
  /** "This morning", "tonight": of this day and no other. */
  isThis?: true;
  day?: Day;
  /** "next week", beside a weekday. */
  week?: true;
  /** From now, in minutes. */
  span?: number;
  rule?: Rule;
  until?: Day;
  except?: Except[];
  place?: { place: string; on: 'arrive' | 'leave' };
  /** "every 30 minutes", for a nag. */
  interval?: number;
}
interface Piece {
  to: number;
  says: Said;
  /** Words such as "morning", which stand only right behind a day or a rule. */
  behind?: true;
}

const { clock: C, span: S, day: D, every: E, place: P } = EN;
export const BY_DAY = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
const WORKDAYS = BY_DAY.slice(0, 5);
const WEEKEND = BY_DAY.slice(5);
const WEEKDAYS: Readonly<Record<string, number>> = NAMES.en.weekdays;
const MONTHS: Readonly<Record<string, number>> = NAMES.en.months;
const NTH: Readonly<Record<string, number>> = E.nth;
const NUMBERS: Readonly<Record<string, number>> = EN.numbers;
const byDayOf = (weekday: number): string => BY_DAY[weekday - 1] ?? '';
/** "Fridays", which is said of every Friday. */
const isPlural = (word: string): boolean => /^[a-z]+days$/.test(word);

/** Finds what a stretch of words says about when, in every way in which it can be meant. */
export class Pieces {
  readonly #all: readonly Token[];
  readonly #end: number;

  constructor(all: readonly Token[], end: number) {
    this.#all = all;
    this.#end = end;
  }

  /** Each way to read all words from `from` to the end. `loose`: a number may stand there without "at". */
  readAll(from: number, o: { loose?: boolean } = {}): Said[] {
    const found: Said[] = [];
    const go = (i: number, says: Said, isBehind: boolean): void => {
      if (i === this.#end) {
        if (Object.keys(says).length > 0) found.push(says);
        return;
      }
      for (const p of this.#at(i, o.loose === true && i === from)) {
        if (p.behind === true && !isBehind) continue;
        const both = merged(says, p.says);
        if (both !== null) go(p.to, both, p.says.day !== undefined || p.says.rule !== undefined);
      }
    };
    go(from, {}, false);
    return found;
  }
  /** Whether anything about time begins here, whatever follows. */
  beginsAt(i: number): boolean {
    return this.#at(i, false).some((p) => p.behind !== true);
  }

  #word(i: number): string {
    return i < this.#end ? (this.#all[i]?.word ?? '') : '';
  }
  #ends = (i: number, phrases: readonly string[]): number[] => endsOf(this.#all, i, this.#end, phrases);
  #after = (i: number, phrases: readonly string[]): number | null =>
    longestOf(this.#all, i, this.#end, phrases);

  #at(i: number, loose: boolean): Piece[] {
    return [
      ...this.#clocks(i, loose),
      ...this.#parts(i),
      ...this.#days(i),
      ...this.#spans(i, loose),
      ...this.#rules(i),
      ...this.#untils(i),
      ...this.#excepts(i),
      ...this.#places(i),
    ];
  }

  // -- The clock

  #clocks(i: number, loose: boolean): Piece[] {
    const at = this.#after(i, C.at);
    return this.#clock(at ?? i, at !== null || loose).map(({ to, clock }) => ({ to, says: { clock } }));
  }
  #clock(i: number, isNamed: boolean): { to: number; clock: Clock }[] {
    const word = this.#word(i);
    const midnight = this.#after(i, C.midnight);
    if (midnight !== null) return [{ to: midnight, clock: { hour: 12, minute: 0, half: 'am' } }];
    const phrase = this.#clockPhrase(i);
    if (phrase !== null) return this.#halved(phrase.to, phrase.clock);
    const [, h, m, glued] = /^(\d{1,2})(?:[:.](\d{2}))?(am|pm|a\.m|p\.m)?$/.exec(word) ?? [];
    const number = h === undefined ? NUMBERS[word] : Number(h);
    const minute = Number(m ?? 0);
    if (number === undefined || number > 23 || minute > 59 || (h === undefined && number > 12)) return [];
    const is24 = number === 0 || number > 12 || (h?.startsWith('0') === true && h.length === 2);
    if (glued !== undefined) {
      if (is24) return [];
      return [{ to: i + 1, clock: { hour: number, minute, half: glued.startsWith('a') ? 'am' : 'pm' } }];
    }
    if (is24) {
      const isTime = m !== undefined || isNamed;
      return isTime ? [{ to: i + 1, clock: { hour: number, minute, is24: true } }] : [];
    }
    const oclock = this.#after(i + 1, C.oclock);
    const isTime = isNamed || oclock !== null || word.includes(':');
    const with12 = number === 12 ? this.#after(i + 1, C.noon_word) : null;
    if (with12 !== null) return [{ to: with12, clock: { hour: 12, minute, half: 'pm' } }];
    return this.#halved(oclock ?? i + 1, { hour: number, minute }).filter(
      (x) => isTime || x.clock.half !== undefined,
    );
  }
  /** The same with "am" or "pm" behind it, when that stands there. */
  #halved(to: number, clock: Clock): { to: number; clock: Clock }[] {
    const [am, pm] = [this.#after(to, C.am), this.#after(to, C.pm)];
    if (am !== null) return [{ to: am, clock: { ...clock, half: 'am' } }];
    if (pm !== null) return [{ to: pm, clock: { ...clock, half: 'pm' } }];
    return [{ to, clock }];
  }
  /** "Half seven" is half past seven; "quarter to six"; "ten past four". */
  #clockPhrase(i: number): { to: number; clock: Clock } | null {
    const hourAt = (to: number | null): number | null => {
      const n = to === null ? undefined : this.#number(to);
      return n !== undefined && n >= 1 && n <= 12 ? n : null;
    };
    const past = (to: number | null, minute: number) => {
      const hour = hourAt(to);
      return to === null || hour === null ? null : { to: to + 1, clock: { hour, minute } };
    };
    const before = (to: number | null, minute: number) => {
      const hour = hourAt(to);
      return to === null || hour === null
        ? null
        : { to: to + 1, clock: { hour: hour === 1 ? 12 : hour - 1, minute: 60 - minute } };
    };
    const named =
      past(this.#after(i, C.half), 30) ??
      past(this.#after(i, C.quarter_past), 15) ??
      before(this.#after(i, C.quarter_to), 15);
    if (named !== null) return named;
    const count = this.#count(i);
    if (count === null || count.n < 1 || count.n > 59) return null;
    const next = this.#after(count.to, C.minutes) ?? count.to;
    return past(this.#after(next, C.past), count.n) ?? before(this.#after(next, C.to), count.n);
  }
  #number(i: number): number | undefined {
    const word = this.#word(i);
    return /^\d{1,3}$/.test(word) ? Number(word) : NUMBERS[word];
  }
  /** A number, also one of two words. */
  #count(i: number): { n: number; to: number } | null {
    const two = NUMBERS[`${this.#word(i)} ${this.#word(i + 1)}`];
    if (two !== undefined) return { n: two, to: i + 2 };
    const n = this.#number(i);
    return n === undefined ? null : { n, to: i + 1 };
  }

  // -- Parts of the day, and days

  #parts(i: number): Piece[] {
    return PARTS.flatMap((part): Piece[] => {
      const { alone, after_day: behind } = EN.parts[part];
      const here = this.#ends(i, alone);
      return [
        ...here.map((to): Piece => {
          const isThis = part === 'tonight' || this.#after(i, D.this) !== null;
          return { to, says: { part, ...(isThis ? { isThis } : {}) } };
        }),
        ...this.#ends(i, behind)
          .filter((to) => !here.includes(to))
          .map((to): Piece => ({ to, says: { part }, behind: true })),
      ];
    });
  }

  #days(i: number): Piece[] {
    const ahead = (days: number) => ({ day: { is: 'ahead', days } }) as const;
    return [
      ...this.#ends(i, D.today).map((to) => ({ to, says: ahead(0) })),
      ...this.#ends(i, D.tomorrow).map((to) => ({ to, says: ahead(1) })),
      ...this.#ends(i, D.after_tomorrow).map((to) => ({ to, says: ahead(2) })),
      ...this.#ends(i, D.next_week).map((to) => ({ to, says: { week: true } as const })),
      ...this.#weekday(i),
      ...this.#date(i),
    ];
  }
  #weekday(i: number): Piece[] {
    const next = this.#after(i, D.next);
    const at = next ?? this.#after(i, [...D.on, ...D.this]) ?? i;
    const word = this.#word(at);
    const weekday = WEEKDAYS[word];
    if (weekday === undefined || isPlural(word)) return [];
    const day: Day = { is: 'weekday', weekday, ...(next === null ? {} : { next: true }) };
    return [{ to: at + 1, says: { day } }];
  }
  /** "the 14th", "14 March", "March 14th, 2027", "2027-03-14". */
  #date(i: number): Piece[] {
    const on = this.#after(i, D.on) ?? i;
    const the = this.#after(on, D.the);
    const at = the ?? on;
    const day = (d: Omit<Day & { is: 'date' }, 'is'>, to: number): Piece[] =>
      d.day >= 1 && d.day <= 31 ? [{ to, says: { day: { is: 'date', ...d } } }] : [];
    const words = [0, 1, 2, 3, 4].map((n) => this.#word(at + n));
    const [a = '', b = '', c = '', d = '', e = ''] = words;
    if (/^\d{4}$/.test(a) && b === '-' && /^\d\d$/.test(c) && d === '-' && /^\d\d$/.test(e))
      return Number(c) >= 1 && Number(c) <= 12
        ? day({ day: Number(e), month: Number(c), year: Number(a) }, at + 5)
        : [];
    const yearAt = (to: number): { year?: number; to: number } => {
      const word = this.#word(to);
      return /^20\d\d$/.test(word) ? { year: Number(word), to: to + 1 } : { to };
    };
    const month = MONTHS[a];
    if (month !== undefined) {
      const n = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(b)?.[1];
      if (n === undefined) return [];
      const { to, ...year } = yearAt(at + 2);
      return day({ day: Number(n), month, ...year }, to);
    }
    const [, n, ordinal] = /^(\d{1,2})(st|nd|rd|th)?$/.exec(a) ?? [];
    if (n === undefined) return [];
    const named = MONTHS[this.#word(this.#after(at + 1, D.of) ?? at + 1)];
    if (named !== undefined) {
      const { to, ...year } = yearAt((this.#after(at + 1, D.of) ?? at + 1) + 1);
      return day({ day: Number(n), month: named, ...year }, to);
    }
    // A number alone is a day only when it is said as one.
    return ordinal === undefined ? [] : day({ day: Number(n) }, at + 1);
  }

  // -- From now, and again and again

  #spans(i: number, loose: boolean): Piece[] {
    const start = this.#after(i, S.in);
    const found = this.#length(start ?? i);
    if (found === null) return [];
    const fromNow = this.#after(found.to, S.from_now);
    if (start === null && fromNow === null && !loose) return [];
    const to = fromNow ?? found.to;
    if (found.minutes % (24 * 60) !== 0 || found.isHours) return [{ to, says: { span: found.minutes } }];
    return [{ to, says: { day: { is: 'ahead', days: found.minutes / (24 * 60) } } }];
  }
  /** "20 minutes", "an hour and a half", "half an hour", "2.5 hours", "1 hour 30 minutes". */
  #length(i: number): { to: number; minutes: number; isHours: boolean } | null {
    const units = { minute: 1, hour: 60, day: 24 * 60, week: 7 * 24 * 60 } as const;
    const unitAt = (at: number): { to: number; minutes: number } | null => {
      for (const [name, minutes] of Object.entries(units)) {
        const to = this.#after(at, S.units[name as keyof typeof units]);
        if (to !== null) return { to, minutes };
      }
      return null;
    };
    const is = (to: number, minutes: number, unit: number) =>
      Number.isInteger(minutes) && minutes > 0 ? { to, minutes, isHours: unit <= 60 } : null;
    const half = this.#after(i, S.half);
    const ofHalf = half === null ? null : unitAt(half);
    if (ofHalf !== null) return ofHalf.minutes === 60 ? is(ofHalf.to, 30, 60) : null;
    const one = this.#after(i, S.a);
    const couple = this.#after(i, S.couple);
    const decimal = /^\d{1,2}\.\d$/.test(this.#word(i)) ? Number(this.#word(i)) : null;
    const count =
      couple !== null
        ? { n: 2, to: couple }
        : decimal !== null
          ? { n: decimal, to: i + 1 }
          : (this.#count(i) ?? (one === null ? null : { n: 1, to: one }));
    if (count === null) return null;
    // "two and a half hours"
    const early = this.#after(count.to, S.and_half);
    const unit = unitAt(early ?? count.to);
    if (unit === null) return null;
    const late = early === null ? this.#after(unit.to, S.and_half) : null;
    const n = count.n + (early === null && late === null ? 0 : 0.5);
    if (late !== null || early !== null) return is(late ?? unit.to, n * unit.minutes, unit.minutes);
    if (unit.minutes === 60) {
      const more = this.#count(this.#after(unit.to, E.and) ?? unit.to);
      const minutes = more === null ? null : this.#after(more.to, S.units.minute);
      if (more !== null && minutes !== null) return is(minutes, n * 60 + more.n, 60);
    }
    return is(unit.to, n * unit.minutes, unit.minutes);
  }

  #rules(i: number): Piece[] {
    const rule = (to: number, r: Rule): Piece => ({ to, says: { rule: r } });
    const weekly = (byDay: readonly string[]): Rule => ({ freq: 'WEEKLY', byDay: [...byDay] });
    const every = this.#after(i, E.every);
    const found: Piece[] = [
      ...this.#ends(i, E.daily).map((to) => rule(to, { freq: 'DAILY' })),
      ...this.#ends(i, E.weekdays).map((to) => rule(to, weekly(WORKDAYS))),
      ...this.#ends(i, E.weekends).map((to) => rule(to, weekly(WEEKEND))),
      ...this.#ends(i, E.weekly).map((to) => rule(to, { freq: 'WEEKLY' })),
      ...this.#ends(i, E.monthly).map((to) => rule(to, { freq: 'MONTHLY' })),
      ...this.#ends(i, E.yearly).map((to) => rule(to, { freq: 'YEARLY' })),
      ...this.#ofMonth(i),
    ];
    const other = this.#after(i, E.other);
    if (other !== null) {
      const unit = this.#after(other, S.units.day);
      const days = this.#weekdays(other, false);
      const week = this.#after(other, S.units.week);
      if (unit !== null) found.push(rule(unit, { freq: 'DAILY', interval: 2 }));
      if (week !== null) found.push(rule(week, { freq: 'WEEKLY', interval: 2 }));
      if (days !== null) found.push(rule(days.to, { ...weekly(days.byDay), interval: 2 }));
    } else if (every !== null) {
      const days = this.#weekdays(every, false);
      if (days !== null) found.push(rule(days.to, weekly(days.byDay)));
      for (const part of PARTS)
        for (const to of this.#ends(every, EN.parts[part].every))
          found.push({ to, says: { rule: { freq: 'DAILY' }, part } });
      const [date] = this.#date(every);
      const day = date?.says.day;
      if (date !== undefined && day?.is === 'date' && day.month !== undefined && day.year === undefined)
        found.push(rule(date.to, { freq: 'YEARLY', byMonth: day.month, byMonthDay: day.day }));
      found.push(...this.#everySome(every));
    }
    const plural = this.#weekdays(this.#after(i, D.on) ?? i, true);
    if (plural !== null) found.push(rule(plural.to, weekly(plural.byDay)));
    return found;
  }
  /** "every 30 minutes", "every two weeks". */
  #everySome(i: number): Piece[] {
    const hour = this.#after(i, S.units.hour);
    if (hour !== null) return [{ to: hour, says: { interval: 60 } }];
    const length = this.#length(i);
    if (length?.isHours === true) return [{ to: length.to, says: { interval: length.minutes } }];
    const count = this.#count(i);
    if (count === null || count.n < 2 || count.n > 52) return [];
    const [days, weeks] = [this.#after(count.to, S.units.day), this.#after(count.to, S.units.week)];
    if (days !== null) return [{ to: days, says: { rule: { freq: 'DAILY', interval: count.n } } }];
    if (weeks !== null) return [{ to: weeks, says: { rule: { freq: 'WEEKLY', interval: count.n } } }];
    return [];
  }
  /** "Monday", "Monday and Thursday", "Mon, Wed and Fri". In the plural when that alone says that it repeats. */
  #weekdays(i: number, plural: boolean): { to: number; byDay: string[] } | null {
    const days = new Set<number>();
    let to = i;
    for (let at = i; ;) {
      const word = this.#word(at);
      const day = WEEKDAYS[word];
      if (day === undefined || (plural && !isPlural(word))) break;
      days.add(day);
      to = at + 1;
      at = this.#after(to, E.and) ?? to;
      at = this.#after(at, D.on) ?? at;
    }
    if (days.size === 0) return null;
    return { to, byDay: [...days].sort((a, b) => a - b).map(byDayOf) };
  }
  /** "on the last weekday of every month", "the first Monday of each month", "on the 14th of every month". */
  #ofMonth(i: number): Piece[] {
    const on = this.#after(i, D.on) ?? i;
    const of = (to: number): number | null => this.#after(to, E.of_every_month);
    const found: Piece[] = [];
    const add = (to: number | null, r: Omit<Rule, 'freq'>): void => {
      const end = to === null ? null : of(to);
      if (end !== null) found.push({ to: end, says: { rule: { freq: 'MONTHLY', ...r } } });
    };
    add(this.#after(on, E.last_day), { byMonthDay: -1 });
    add(this.#after(on, E.last_weekday), { byDay: [...WORKDAYS], bySetPos: -1 });
    for (const [phrase, nth] of Object.entries(NTH)) {
      const at = this.#after(on, [phrase]);
      const weekday = at === null ? undefined : WEEKDAYS[this.#word(at)];
      if (at !== null && weekday !== undefined) add(at + 1, { byDay: [`${nth}${byDayOf(weekday)}`] });
    }
    const [date] = this.#date(i);
    const day = date?.says.day;
    if (date !== undefined && day?.is === 'date' && day.month === undefined)
      add(date.to, { byMonthDay: day.day });
    return found;
  }

  #untils(i: number): Piece[] {
    const at = this.#after(i, E.until);
    if (at === null) return [];
    return this.#days(at).flatMap(({ to, says }) =>
      says.day === undefined ? [] : [{ to, says: { until: says.day } }],
    );
  }
  #excepts(i: number): Piece[] {
    return this.#ends(i, E.except).flatMap((at): Piece[] => {
      const holidays = this.#after(at, E.holidays);
      if (holidays !== null) return [{ to: holidays, says: { except: [{ holidays: true }] } }];
      const weekend = this.#after(at, E.weekend);
      if (weekend !== null) return [{ to: weekend, says: { except: [{ byDay: [...WEEKEND] }] } }];
      const days = this.#weekdays(this.#after(at, D.on) ?? at, true);
      if (days !== null) return [{ to: days.to, says: { except: [{ byDay: days.byDay }] } }];
      return this.#date(at).flatMap(({ to, says }) =>
        says.day === undefined ? [] : [{ to, says: { except: [{ day: says.day }] } }],
      );
    });
  }

  #places(i: number): Piece[] {
    const label = (at: number, on: 'arrive' | 'leave'): Piece[] =>
      Object.entries(P.labels).flatMap(([words, place]) =>
        this.#ends(at, [words]).map((to) => ({ to, says: { place: { place, on } } })),
      );
    return [
      ...this.#ends(i, P.arrive).flatMap((at) => label(at, 'arrive')),
      ...this.#ends(i, P.leave).flatMap((at) => label(at, 'leave')),
    ];
  }
}

/** Both together, or null when they say the same thing twice. */
function merged(a: Said, b: Said): Said | null {
  const both: Said = { ...a, ...b };
  if (a.except !== undefined && b.except !== undefined) both.except = [...a.except, ...b.except];
  for (const key of Object.keys(b) as (keyof Said)[]) {
    if (a[key] === undefined || key === 'except') continue;
    // "Friday the 14th"
    if (key !== 'day' || a.day?.is !== 'weekday' || a.day.next === true || b.day?.is !== 'date') return null;
    both.day = { ...b.day, weekday: a.day.weekday };
  }
  return both;
}
