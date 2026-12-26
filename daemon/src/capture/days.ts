import names from '../../../shared/grammar/names.json' with { type: 'json' };
import type { Read } from './numbers.ts';
import { SMALL } from './tables.ts';
import { type Token, phraseEnd } from './tokens.ts';

const WEEKDAYS: Readonly<Record<string, number>> = { ...names.en.weekdays, ...names.de.weekdays };
const MONTHS: Readonly<Record<string, number>> = { ...names.en.months, ...names.de.months };

/** Words for a day by its distance from this one. */
const NEAR: readonly [days: number, phrases: string][] = [
  [
    0,
    `today|this morning|this afternoon|this evening|this noon|tonight|earlier today|just now|right now|now|heute|heute
    morgen|heute früh|heute vormittag|heute mittag|heute nachmittag|heute abend|heute nacht|jetzt`,
  ],
  [
    -1,
    `yesterday|yesterday morning|yesterday afternoon|yesterday evening|last night|gestern|gestern morgen|gestern früh|gestern
    vormittag|gestern mittag|gestern nachmittag|gestern abend|letzte nacht`,
  ],
  [-2, 'the day before yesterday|day before yesterday|vorgestern'],
];
const PHRASES = NEAR.flatMap(([days, phrases]) =>
  phrases.split('|').map((p) => ({ days, words: p.trim().split(/\s+/) })),
);

const plain = (day: string): Temporal.PlainDate => Temporal.PlainDate.from(day);
const numberOf = (t: Token | undefined): number | undefined =>
  t?.kind === 'number' && /^\d{1,2}$/.test(t.word) ? Number(t.word) : SMALL.get(t?.word ?? '');

/**
 * The days that can be named from here on. Something that happened lies behind us: a weekday is the last one, a day without
 * its year the last that there was, and what is still to come is no day at all.
 */
export function daysAt(all: readonly Token[], i: number, today: string): Read<string>[] {
  const now = plain(today);
  const at = (to: number, day: Temporal.PlainDate): Read<string>[] =>
    Temporal.PlainDate.compare(day, now) > 0 ? [] : [{ to, value: day.toString() }];
  const near = PHRASES.flatMap(({ days, words }) => {
    const to = phraseEnd(all, i, words);
    return to === null ? [] : at(to, now.add({ days }));
  });
  if (near.length > 0) return near;

  const ago = daysAgo(all, i);
  if (ago !== null) return at(ago.to, now.subtract({ days: ago.value }));
  const lead = ['on', 'last', 'am', 'letzten', 'the'].includes(all[i]?.word ?? '') ? 1 : 0;
  const more = lead === 1 && all[i + 1]?.word === 'the' ? 1 : 0;
  const from = i + lead + more;
  const iso = all[from]?.kind === 'number' && all[from + 1]?.word === '-' ? isoDay(all, from) : null;
  if (iso !== null) return at(iso.to, iso.value);
  const weekday = WEEKDAYS[all[from]?.word ?? ''];
  if (weekday !== undefined) {
    const back = (now.dayOfWeek - weekday + 7) % 7;
    // On a Monday "Monday" can be this day and the last one.
    return back === 0 && all[i]?.word !== 'last' ? [] : at(from + 1, now.subtract({ days: back || 7 }));
  }
  return monthDay(all, from, now);
}

/** `3 days ago`, `vor drei Tagen`, `a week ago`. */
function daysAgo(all: readonly Token[], i: number): Read<number> | null {
  const isGerman = all[i]?.word === 'vor';
  const n = i + (isGerman ? 1 : 0);
  const count = ['a', 'an', 'einem', 'einer'].includes(all[n]?.word ?? '') ? 1 : numberOf(all[n]);
  const unit = all[n + 1]?.word ?? '';
  const days = /^(?:days?|tag(?:en)?)$/.test(unit) ? 1 : /^(?:weeks?|wochen?)$/.test(unit) ? 7 : 0;
  if (count === undefined || days === 0 || (!isGerman && all[n + 2]?.word !== 'ago')) return null;
  return { to: n + (isGerman ? 2 : 3), value: count * days };
}
/** `2026-12-03`, of which the tokens are numbers with signs between. */
function isoDay(all: readonly Token[], i: number): Read<Temporal.PlainDate> | null {
  const parts = all.slice(i, i + 5);
  const isTight = parts.every((t, n) => n === 0 || parts[n - 1]?.to === t.from);
  const text = parts.map((t) => t.word).join('');
  if (!isTight || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const day = made(Number(text.slice(0, 4)), Number(text.slice(5, 7)), Number(text.slice(8)));
  return day === null ? null : { to: i + 5, value: day };
}
function monthDay(all: readonly Token[], i: number, now: Temporal.PlainDate): Read<string>[] {
  // `3rd` is a number and two letters.
  const dayAt = (n: number): Read<number> | null => {
    const value = numberOf(all[n]);
    const isOrdinal = ['st', 'nd', 'rd', 'th'].includes(all[n + 1]?.word ?? '');
    const to = n + (isOrdinal ? 2 : 1);
    return value === undefined ? null : { to: all[to]?.word === 'of' ? to + 1 : to, value };
  };
  const [first, second] = [dayAt(i), dayAt(i + 1)];
  const isFirst = first !== null && MONTHS[all[first.to]?.word ?? ''] !== undefined;
  const month = MONTHS[all[isFirst ? first.to : i]?.word ?? ''];
  const day = isFirst ? first : second;
  if (month === undefined || day === null || all[day.to]?.kind === 'number') return [];
  const to = isFirst ? day.to + 1 : day.to;
  if (all[to]?.kind === 'number' && /^\d{4}$/.test(all[to].word)) {
    const said = made(Number(all[to].word), month, day.value);
    return said === null || Temporal.PlainDate.compare(said, now) > 0
      ? []
      : [{ to: to + 1, value: said.toString() }];
  }
  const last = [made(now.year, month, day.value), made(now.year - 1, month, day.value)].find(
    (d) => d !== null && Temporal.PlainDate.compare(d, now) <= 0,
  );
  return last == null ? [] : [{ to, value: last.toString() }];
}
function made(year: number, month: number, day: number): Temporal.PlainDate | null {
  try {
    return Temporal.PlainDate.from({ year, month, day }, { overflow: 'reject' });
  } catch {
    return null;
  }
}
