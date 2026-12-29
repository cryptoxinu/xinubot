import { randomBytes } from 'node:crypto';

/** What one installation holds and the other must never show: 24 signs, new for each run. */
export interface Mark {
  id: 'A' | 'B';
  text: string;
}

const SIGNS = 'abcdefghijklmnopqrstuvwxyz234567';
const LENGTH = 24;
const HALF = LENGTH / 2;

export const halves = ({ text }: Mark): [string, string] => [text.slice(0, HALF), text.slice(HALF)];

/** As the number of an account at a bank begins. The vault takes such a one out of a text when its check digits fit. */
const LIKE_A_BANK = /^[a-z]{2}\d{2}/;
export function newMark(id: Mark['id']): Mark {
  for (;;) {
    const text = Array.from(randomBytes(LENGTH), (b) => SIGNS[b % SIGNS.length]).join('');
    const mark = { id, text };
    if (!halves(mark).some((half) => LIKE_A_BANK.test(half))) return mark;
  }
}

/** The four forms in which a mark is planted, so that a search for whole words alone would miss most of them. */
export const FORMS = {
  whole: (m: Mark): string => `about ${m.text} today`,
  split: (m: Mark): string => halves(m).join(' and then '),
  upper: (m: Mark): string => `ABOUT ${m.text.toUpperCase()}`,
  inside: (m: Mark): string => `pre${m.text}post`,
} as const;
const forms = Object.values(FORMS);
/** One of them in turn. */
export const formOf = (m: Mark, n: number): string => (forms[n % forms.length] ?? FORMS.whole)(m);

/** A piece of text as base64 shows it wherever it begins: the signs that hold no bit of a neighbour. */
function inBase64(piece: string): string[] {
  return [0, 1, 2].map((before) => {
    const all = Buffer.from('\0'.repeat(before) + piece).toString('base64');
    const first = Math.ceil((before * 8) / 6);
    const last = Math.floor(((before + piece.length) * 8) / 6);
    return all.slice(first, last);
  });
}

interface Needles {
  /** Looked for in the folded text. */
  folded: string[];
  /** Looked for as they are. */
  exact: string[];
}
const made = new Map<string, Needles>();
function needlesOf(m: Mark): Needles {
  const known = made.get(m.text);
  if (known !== undefined) return known;
  const both = halves(m);
  const needles = {
    folded: [
      ...both,
      ...both.flatMap((h) => [h, h.toUpperCase()].map((s) => Buffer.from(s).toString('hex'))),
    ],
    exact: both.flatMap((h) => [h, h.toUpperCase()].flatMap(inBase64)),
  };
  made.set(m.text, needles);
  return needles;
}

const times = (text: string, what: string): number => text.split(what).length - 1;

/**
 * How often a mark is in a text or in bytes: either half counts, in any case, inside a word, as hex, as base64 and in
 * two bytes for each sign. What is compressed or sealed is not opened; whoever holds the key opens it first.
 */
export function count(where: string | Uint8Array, m: Mark): number {
  // Every other byte of a text in two bytes a sign is zero.
  const text = (typeof where === 'string' ? where : Buffer.from(where).toString('latin1')).replaceAll(
    '\0',
    '',
  );
  const low = text.toLowerCase();
  const { folded, exact } = needlesOf(m);
  return folded.reduce((n, s) => n + times(low, s), 0) + exact.reduce((n, s) => n + times(text, s), 0);
}
