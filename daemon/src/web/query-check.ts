export type Contact = 'email' | 'phone' | 'digits';
export interface Checked {
  /** What may leave this Mac. Empty when nothing is left to search for. */
  sent: string;
  cut: boolean;
  /** What was found, each kind once. */
  contact: Contact[];
}

/** 07-contracts, section 11 (R-268). */
export const MAX_QUERY = 200;

const EMAIL = /[\p{L}\p{N}._%+'-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
/** Groups of digits with at most three signs between two of them, as people write a number. */
const GROUPED = /(?:\+|\()?\d+(?:[\s().\-/‐-―]{1,3}\d+)+/g;
const IN_A_ROW = /(?<![+\d])\d{8,}/g;
const PLUS = /\+\d{7,}/g;
const YEAR = /^(?:19|20)\d\d$/;

function kindOf(text: string): Contact | null {
  const groups = text.match(/\d+/g) ?? [];
  const count = groups.join('').length;
  if (groups.length >= 8 && groups.every((g) => g.length === 1)) return 'digits';
  if (count < 7 || count > 17) return groups.some((g) => g.length >= 8) ? 'digits' : null;
  // `+`, `00` and an area code in brackets say what it is, whatever its groups look like.
  if (/^\+/.test(text) || /^00[1-9 ]/.test(text) || (/\(\d{2,5}\)/.test(text) && count >= 8)) return 'phone';
  if (groups.some((g) => YEAR.test(g))) return null;
  if (groups.length === 5 && text.startsWith('0') && groups.every((g) => g.length === 2)) return 'phone';
  if (!groups.some((g) => g.length >= 3)) return null;
  // `120.0.6099.109` is a version: no number that is dialled has a group of one digit behind the first.
  if (groups.slice(1).some((g) => g.length === 1)) return null;
  // `1 299 000` is a price or a count. From nine digits on it is as well a number that is dialled.
  const thousands = groups.slice(1).every((g) => g.length === 3) && /^[1-9]\d{0,2}$/.test(groups[0] ?? '');
  return thousands && count < 9 ? null : 'phone';
}

/** Written as anybody would type it: signs that cannot be seen and digits of other scripts hide a number. */
const plain = (text: string): string =>
  text
    .normalize('NFKC')
    .replaceAll(/\p{Cf}/gu, '')
    .replaceAll(/\p{Nd}/gu, (d) => String(digitOf(d)));
function digitOf(d: string): number {
  // The ten digits of a script stand one after the other, and the first has a sign before it that is none.
  const code = d.codePointAt(0) ?? 48;
  if (code < 128) return code - 48;
  let zero = code;
  while (code - zero < 9 && /\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1;
  return code - zero;
}

/**
 * What of a query may go to a listed search provider. The redactor has seen it before. In a private context an address,
 * a telephone number and eight digits in a row are taken out of it; nobody is asked (R-268).
 * `most`: what is left of the limit, when something else of the question has used a part of it.
 */
export function checkQuery(
  redacted: string,
  o: { private: boolean; most?: number } = { private: true },
): Checked {
  const found = new Set<Contact>();
  const taken = (kind: Contact | null, text: string): string => {
    if (kind === null) return text;
    found.add(kind);
    return o.private ? ' ' : text;
  };
  const text = plain(redacted)
    .replaceAll(EMAIL, (m) => taken('email', m))
    .replaceAll(GROUPED, (m) => taken(kindOf(m), m))
    .replaceAll(PLUS, (m) => taken('phone', m))
    .replaceAll(IN_A_ROW, (m) => taken('digits', m))
    .replaceAll(/\s+/g, ' ')
    .trim();
  const most = o.most ?? MAX_QUERY;
  const cut = text.length > most;
  const sent = cut ? text.slice(0, most).replace(/[\uD800-\uDBFF]$/, '') : text;
  return { sent: /[\p{L}\p{N}]/u.test(sent) ? sent : '', cut, contact: [...found] };
}

/** The words of a question without case, signs and order: the same words are the same question. */
export const wordsOf = (query: string): string =>
  [
    ...new Set(
      plain(query)
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu) ?? [],
    ),
  ]
    .sort()
    .join(' ');
