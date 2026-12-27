import type { ErrandFieldKind } from '@xinu/proto';

/** What a field holds, beside what was to stand in it (rule 17). */
export type Now = 'empty' | 'matches' | 'differs' | 'unreadable';

/** One spelling, for every form in which a page shows the same words. */
const flat = (s: string): string => s.normalize('NFC').replace(/\s+/gu, ' ').trim();

/** The calling code at the head of these digits. No code begins with another one. */
const CALLING =
  /^(?:1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|(?:2[1-689]|3[578]|42|5[09]|6[7-9]|8[0578]|9[679])\d)/;
/** Of these countries a number at home is written without a sign before it, or with the nought that it has abroad too. */
const AS_IT_IS = new Set([
  ...[
    '1',
    '30',
    '34',
    '39',
    '45',
    '47',
    '48',
    '65',
    '350',
    '351',
    '352',
    '354',
    '356',
    '357',
    '371',
    '372',
    '420',
  ],
]);
/** Every way to write this number, in digits: with its country and as it is dialled there. */
function waysOf(text: string): Set<string> {
  const digits = text.replace(/\D/g, '');
  const isAbroad = text.trim().replace(/^\(/, '').startsWith('+');
  const whole = isAbroad ? digits : digits.startsWith('00') ? digits.slice(2) : null;
  if (whole === null) return new Set([digits]);
  const code = CALLING.exec(whole)?.[0];
  if (code === undefined) return new Set([`+${whole}`]);
  const rest = whole.slice(code.length);
  return new Set([`+${whole}`, AS_IT_IS.has(code) ? rest : `0${rest}`]);
}
/** `+44 7700 900123`, `0044 7700 900123` and `07700 900123` are one number. What was cut off or put in between is another one. */
function isSamePhone(planned: string, now: string): boolean {
  const [a, b] = [waysOf(planned), waysOf(now)];
  // Two that name their country are one only with the same country.
  if (a.size === 2 && b.size === 2) return [...a][0] === [...b][0];
  return [...a].some((x) => b.has(x));
}

/** A field for a number holds it as code reads it, however the browser shows it. */
const isSameNumber = (planned: string, now: string): boolean =>
  planned.trim() !== '' && now.trim() !== '' && Number(planned) === Number(now);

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
      return flat(planned) === flat(now);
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
