import type { ErrandFieldKind } from '@xinu/proto';

/** What a field holds, beside what was to stand in it (rule 17). */
export type Now = 'empty' | 'matches' | 'differs' | 'unreadable';

const digits = (s: string): string => s.replace(/\D/g, '');
/** One spelling, for every form in which a page shows the same words. */
const flat = (s: string): string => s.normalize('NFC').replace(/\s+/gu, ' ').trim();

/** `+44 7700 900123`, `0044 7700 900123` and `07700 900123` are one number. What was cut off or put in between is another one. */
function isSamePhone(planned: string, now: string): boolean {
  const [a, b] = [digits(planned), digits(now)].map((x) => x.replace(/^0+/, '')) as [string, string];
  const [long, short] = a.length >= b.length ? [a, b] : [b, a];
  // A field beside a list of countries shows the number without its first digits, and at most three name a country.
  return short.length >= 6 && (long === short || (long.length - short.length <= 3 && long.endsWith(short)));
}

/** A number as a page writes it: 1234.5, 1,234.50 and 1.234,5 are one. Null: it is none, or could be two. */
function numberIn(text: string, isWhole: boolean): number | null {
  const s = text.replace(/[\s\u00A0\u202F']/gu, '');
  if (!/^[+-]?\d[\d.,]*$/.test(s)) return null;
  const marks = s.match(/[.,]/g) ?? [];
  const last = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  if (marks.length === 0) return Number(s);
  const isGroups = new Set(marks).size === 1 && /^[+-]?\d{1,3}(?:[.,]\d{3})+$/.test(s);
  // One mark before three digits parts thousands or a fraction. A whole number was typed, so it stayed one.
  if (isGroups && (marks.length > 1 || isWhole)) return Number(s.replace(/[.,]/g, ''));
  if (isGroups) return null;
  if (new Set(marks).size === 1 && marks.length > 1) return null;
  return Number(`${s.slice(0, last).replace(/[.,]/g, '')}.${s.slice(last + 1)}`);
}
function isSameNumber(planned: string, now: string): boolean {
  if (flat(planned) === flat(now)) return true;
  const mine = Number(planned);
  return Number.isFinite(mine) && numberIn(now, Number.isInteger(mine)) === mine;
}

/** A day, however the page puts it: its digits are there in the order of one of the three ways to write it. */
function isSameDay(planned: string, now: string): boolean {
  const day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(planned);
  if (day === null) return flat(planned) === flat(now);
  const [, y = '', m = '', d = ''] = day;
  const parts = now.split(/\D+/).filter((x) => x !== '');
  const is = (...order: string[]): boolean =>
    parts.length === 3 && parts.every((x, i) => Number(x) === Number(order[i]));
  // Of 03.04. nobody can say which is the month: a field that turned them round is not the same.
  return is(y, m, d) || is(d, m, y) || (Number(d) > 12 && is(m, d, y));
}

function isSamePlace(planned: string, now: string): boolean {
  const of = (s: string): string | null => {
    const u = URL.parse(/^[a-z][a-z\d+.-]*:/i.test(s.trim()) ? s.trim() : `https://${s.trim()}`);
    return u === null ? null : u.href.replace(/^http:/, 'https:').replace(/\/$/, '');
  };
  return of(planned) !== null && of(planned) === of(now);
}

function isSame(kind: ErrandFieldKind, planned: string, now: string): boolean {
  switch (kind) {
    case 'phone':
      return isSamePhone(planned, now);
    case 'number':
      return isSameNumber(planned, now);
    case 'date':
      return isSameDay(planned, now);
    case 'url':
      return isSamePlace(planned, now);
    case 'email':
      return flat(planned).toLowerCase() === flat(now).toLowerCase();
    case 'choice':
    case 'multi_choice':
    case 'check':
    case 'file':
      return planned === now;
    case 'password':
    case 'code':
      return false;
    case 'text':
    case 'long_text':
    case 'unknown':
      return flat(planned) === flat(now);
  }
}

/** A box that is not ticked and a list without a choice hold nothing. */
export const isEmptyValue = (kind: ErrandFieldKind, value: string): boolean =>
  value.trim() === '' || (kind === 'check' && value === 'false');

/** Null for `now`: the field is gone, or cannot be read. */
export function compare(kind: ErrandFieldKind, planned: string, now: string | null): Now {
  if (now === null || kind === 'password' || kind === 'code') return 'unreadable';
  const [wants, has] = [!isEmptyValue(kind, planned), !isEmptyValue(kind, now)];
  if (!has) return wants ? 'empty' : 'matches';
  return wants && isSame(kind, planned, now) ? 'matches' : 'differs';
}
