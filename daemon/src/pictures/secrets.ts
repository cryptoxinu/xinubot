import { createHash } from 'node:crypto';
import type { RedactKind, Redactor } from '../ports.ts';
import {
  ABOUT_A_VALUE,
  PASSWORD_WORD,
  PATTERNS,
  PLACEHOLDERS,
  SECRET_WORD,
  TOKEN_WORD,
  placeholder,
} from '../redact/patterns.ts';

/**
 * The check of the words in a picture. A picture has no sentences: Xinu Host gives the pieces of a line with two blanks
 * between them and the lines under each other, so that a card number stands in groups, and a password beside its name or
 * under it, without a colon. The redactor of all texts expects none of that, so these are looked for here first.
 */
export interface Judged {
  /** With a mark in the place of each secret. */
  text: string;
  hides: RedactKind[];
}
type Redacts = Pick<Redactor, 'redact'>;
interface Find {
  start: number;
  end: number;
  kind: RedactKind;
}

/** Raised by whoever changes what is found here. */
const OWN_VERSION = 1;
/** What a verdict was reached with. One of another version is reached again. */
export const JUDGE_VERSION = createHash('sha256')
  .update(
    JSON.stringify([
      OWN_VERSION,
      ...PATTERNS.map((p) => [p.kind, p.find.source, p.find.flags, String(p.accept)]),
    ]),
  )
  .digest('hex')
  .slice(0, 16);

export function judge(raw: string, redactor: Redacts): Judged {
  const hides: RedactKind[] = [];
  const redact = (text: string): string => {
    const { text: left, hits } = redactor.redact(text, 'store');
    hides.push(...hits.map((h) => h.kind));
    return left;
  };
  const own = (text: string, finds: Find[]): string => {
    let out = '';
    let at = 0;
    for (const f of finds.sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (f.start < at) continue;
      hides.push(f.kind);
      out += `${text.slice(at, f.start)}${placeholder(f.kind)}`;
      at = f.end;
    }
    return out + text.slice(at);
  };
  const cards = own(raw, cardsIn(raw, redactor));
  const named = own(cards, namedIn(cards));
  // Then as every other text is read, and once more with the pieces of each line next to each other.
  const left = redact(named);
  const close = left.replace(/[^\S\n]{2,}/g, ' ');
  const again = close === left ? close : redact(close);
  return { text: (again === close ? left : again).trim(), hides };
}

// -- Cards

/** What stands between two groups of a card: blanks, a dot, a hyphen or the end of a line. */
const BETWEEN = /^[\s.·•–-]{1,12}$/;
/** Of the digits before it, where a new group may begin: 4-4-4-4, the same with three more, and 4-6-5 or 4-6-4. */
const CUTS = [
  { at: new Set([4, 8, 12]), whole: 16 },
  { at: new Set([4, 8, 12, 16]), whole: 19 },
  { at: new Set([4, 10]), whole: 15 },
  { at: new Set([4, 10]), whole: 14 },
];
/** So many groups in a row are a table, in which one of ten runs of sixteen digits looks like a card. */
const TABLE = 8;
const CARD_WORD = /card|karte|visa|master|amex|credit|debit|carte|tarjeta|valid (?:thru|until)|expir/i;

function cardsIn(text: string, redactor: Redacts): Find[] {
  const groups = [...text.matchAll(/(?<![\p{L}\d])\d+(?![\p{L}\d])/gu)].map((m) => ({
    ...{ start: m.index, end: m.index + m[0].length, digits: m[0] },
  }));
  type Group = (typeof groups)[number];
  const runs: Group[][] = [];
  for (const g of groups) {
    const last = runs.at(-1)?.at(-1);
    if (last !== undefined && BETWEEN.test(text.slice(last.end, g.start))) runs.at(-1)?.push(g);
    else runs.push([g]);
  }
  const isCard = (digits: string): boolean =>
    redactor.redact(`card ${digits}`, 'store').hits.some((h) => h.kind === 'card_number');
  const found: Find[] = [];
  for (const run of runs) {
    if (run.length > TABLE && !CARD_WORD.test(text)) continue;
    for (let i = 0; i < run.length; i++) {
      const [first] = run.slice(i, i + 1);
      if (first === undefined) break;
      const next = CUTS.flatMap(({ at, whole }) => {
        let digits = first.digits;
        let k = i;
        while (k + 1 < run.length && at.has(digits.length)) digits += run[++k]?.digits ?? '';
        const last = run[k];
        return last !== undefined && k > i && digits.length === whole && isCard(digits) ? [{ k, last }] : [];
      }).sort((a, b) => b.k - a.k)[0];
      if (next === undefined) continue;
      found.push({ start: first.start, end: next.last.end, kind: 'card_number' });
      i = next.k;
    }
  }
  return found;
}

// -- What stands beside its name, or under it

const OF = String.raw`(?:[\p{L}\d'’-]{1,20}[ ]){0,3}?`;
const NAMES: readonly { kind: RedactKind; name: string }[] = [
  {
    kind: 'password',
    name: String.raw`${PASSWORD_WORD}|(?:wi-?fi|wireless|wlan|network|security|wpa[23]?(?:-psk)?|wep|pre-?shared) ?key|passkey|psk`,
  },
  { kind: 'password', name: 'pin(?: (?:code|number))?' },
  { kind: 'api_key', name: SECRET_WORD },
  { kind: 'token', name: TOKEN_WORD },
];
/** A piece that is only the name of something: "New password", "WiFi Key:", "PIN (guest)". */
const NAMED = NAMES.map(({ kind, name }) => ({
  ...{ kind, isPin: name.startsWith('pin') },
  whole: new RegExp(`^${OF}(?:${name})(?: \\([^()]{1,20}\\))? ?[:*]?$`, 'iu'),
  /** The name and what it names in one piece. */
  begins: new RegExp(`^${OF}(?:${name})(?: \\([^()]{1,20}\\))?[: ] ?(?=\\S)`, 'iu'),
}));
/** The other names in a form, which are no value of the one before them. */
const OTHER_NAME =
  /^(?:(?:your|full|first|last|account|network|wi-?fi) )?(?:user(?:[ -]?name)?|name|e-?mail(?: address)?|login|log ?in|account|ssid|network|security|url|website|address|phone|username or e-?mail)(?: name)? ?[:*]?$/i;
/** What a button or a field says about a password. */
const BUTTONS = new Set(
  [
    'show hide change changes edit set reset reveal view copy copied save saved cancel next back continue submit send',
    'login signin signup register create created generate generated update updated confirm repeat retype enter type choose',
    'forgot forget username user email name security settings account accounts manager length level policy protected',
    'hidden visible yes no on off never always today yesterday remember medium good excellent help more options and',
  ].flatMap((line) => line.split(' ')),
);
const isWord = (s: string): boolean => {
  const word = s.toLowerCase().replace(/^[("'“”‘’]+|[)"'“”‘’.!?:,;]+$/g, '');
  return ABOUT_A_VALUE.has(word) || BUTTONS.has(word);
};
/** Digits among letters, a sign within, or capitals where no word has them. */
const isMixed = (s: string): boolean =>
  /\p{L}/u.test(s) &&
  (/\d/.test(s) || /[^\p{L}\d'’.,:;!?()"“”-]/u.test(s) || /\p{Ll}\p{Lu}/u.test(s) || /[!?]./.test(s));
/** What tells of a password and is none: when it was changed, how long it has to be. */
const TELLS =
  /^(?:ago|changed|updated|characters?|letters?|digits?|numbers?|minutes?|hours?|days?|weeks?|months?|years?|must|should|least|expires?|required|(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*|\d{1,2}([./-])\d{1,2}\1\d{2,4}|\d{4}-\d\d-\d\d|\d{1,2}[:.]\d\d|\+\d+)[.,:;]?$/i;
const HAS_MARK = new RegExp(PLACEHOLDERS.source);

type Near = 'beside' | 'below' | 'same';
/** Whether a piece is what the name before it names. The further away, the more it has to look like a secret. */
function isValue(piece: string, near: Near, kind: RedactKind, isPin: boolean): boolean {
  if (HAS_MARK.test(piece) || OTHER_NAME.test(piece)) return false;
  if (NAMED.some(({ whole }) => whole.test(piece))) return false;
  if (isPin) return /^\d{4,5}$/.test(piece);
  const parts = piece.split(' ');
  if (!/[\p{L}\d]/u.test(piece) || parts.length > 8 || parts.some((s) => TELLS.test(s))) return false;
  if (kind !== 'password')
    return /[A-Za-z]/.test(piece) && /\d/.test(piece) && piece.replaceAll(' ', '').length >= 12;
  const [first = ''] = parts;
  if (parts.length > 1) return parts.some((s) => s.length >= 4 && isMixed(s)) || /^[\d -]{4,}$/.test(piece);
  if (first.length < 4 || isWord(first)) return false;
  if (near === 'beside') return true;
  // Under a name stand buttons and other names as well, which begin with a capital.
  return isMixed(first) || /^\d{4,}$/.test(first) || (near === 'below' && /^\p{Ll}{4,}$/u.test(first));
}

interface Piece {
  text: string;
  start: number;
}
const piecesOf = (line: string, start: number): Piece[] =>
  [...line.matchAll(/\S+(?: \S+)*/g)].map((m) => ({ text: m[0], start: start + m.index }));

function namedIn(text: string): Find[] {
  let at = 0;
  const rows = text.split('\n').flatMap((line) => {
    const pieces = piecesOf(line, at);
    at += line.length + 1;
    return pieces.length === 0 ? [] : [pieces];
  });
  const found: Find[] = [];
  const take = (p: Piece | undefined, near: Near, { kind, isPin }: (typeof NAMED)[number]): boolean => {
    if (p === undefined || !isValue(p.text, near, kind, isPin)) return false;
    found.push({ start: p.start, end: p.start + p.text.length, kind });
    return true;
  };
  const isName = (p: Piece): boolean =>
    OTHER_NAME.test(p.text) || NAMED.some(({ whole }) => whole.test(p.text));
  for (const [r, row] of rows.entries())
    for (const [c, piece] of row.entries()) {
      const name = NAMED.find(({ whole }) => whole.test(piece.text));
      if (name === undefined) {
        // "Password Tr0ub4dor" as one piece.
        for (const one of NAMED) {
          const length = one.begins.exec(piece.text)?.[0].length ?? 0;
          if (length === 0) continue;
          const rest = { text: piece.text.slice(length), start: piece.start + length };
          if (take(rest, 'same', one)) break;
        }
        continue;
      }
      if (take(row[c + 1], 'beside', name)) continue;
      // The heads of a table: every row under them.
      if (row.length > 1 && row.every(isName)) {
        for (const under of rows.slice(r + 1)) {
          if (under.length !== row.length) break;
          take(under[c], 'beside', name);
        }
        continue;
      }
      // Under it; or, where names stand under each other, as far under them as it stands among them.
      let above = 0;
      while (rows[r - above - 1]?.length === 1 && rows[r - above - 1]?.every(isName) === true) above += 1;
      for (const down of above === 0 ? [1] : [1 + above, 1]) {
        const under = rows[r + down];
        // A longer piece is a sentence, and what follows it a sentence or an answer.
        const near = piece.text.split(' ').length > 2 ? 'same' : 'below';
        if (take(under?.[c] ?? under?.[0], near, name)) break;
      }
    }
  return found;
}
