import { createHash } from 'node:crypto';
import type { RedactKind, Redactor } from '../ports.ts';
import { CODE_PARTS } from '../redact/codes.ts';
import {
  ABOUT_A_VALUE,
  PASSWORD_WORD,
  PATTERNS,
  PATTERN_PARTS,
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
  /** A further piece of the secret before it, which counts once. */
  more?: boolean;
}

export function judge(raw: string, redactor: Redacts): Judged {
  const hides: RedactKind[] = [];
  const redact = (text: string): string => {
    // One reading of a file is for every conversation that has it, and each takes out its own words where it uses it.
    const { text: left, hits } = redactor.redact(text, 'store', { thread: null });
    hides.push(...hits.map((h) => h.kind));
    return left;
  };
  const own = (text: string, finds: Find[]): string => {
    let out = '';
    let at = 0;
    for (const f of finds.sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (f.start < at) continue;
      if (f.more !== true) hides.push(f.kind);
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

/** What stands between two groups of a card: blanks, a sign that divides, or the end of a line. */
const BETWEEN = /^[\s.·•|/,_–-]{1,12}$/;
/** Of the digits before it, where a new group may begin: 4-4-4-4, the same with three more, and 4-6-5 or 4-6-4. */
const CUTS = [
  { at: new Set([4, 8, 12]), whole: 16 },
  { at: new Set([4, 8, 12, 16]), whole: 19 },
  { at: new Set([4, 10]), whole: 15 },
  { at: new Set([4, 10]), whole: 14 },
];
/** So many groups of four in a row are a table, in which one of ten runs of sixteen digits looks like a card. */
const TABLE = 8;
const CARD_WORD = /card|karte|visa|master|amex|credit|debit|carte|tarjeta|valid (?:thru|until)|expir/i;
/** What stands beside the number on a card: its date, its code, or a word for it. */
const CARD_SIGN =
  /(?<!\p{L})(?:exp|cvv2?|cvc2?|cv|cid|thru)(?!\p{L})|(?<![\d/])(?:0[1-9]|1[0-2]) ?\/ ?(?:20)?\d\d(?![\d/])/iu;
/** So many lines of other words may stand between two rows of a number, and so many pieces in a row are looked at. */
const APART = 2;
const PLACES = 8;

interface Group {
  start: number;
  end: number;
  digits: string;
}

function cardsIn(text: string, redactor: Redacts): Find[] {
  const groups = [...text.matchAll(/(?<![\p{L}\d])\d+(?![\p{L}\d])/gu)].map((m): Group => ({
    start: m.index,
    end: m.index + m[0].length,
    digits: m[0],
  }));
  const isLong = (run: Group[]): boolean => run.filter((g) => g.digits.length === 4).length > TABLE;
  const saysCard = CARD_WORD.test(text);
  const isCard = (digits: string): boolean =>
    redactor.redact(`card ${digits}`, 'store', { thread: null }).hits.some((h) => h.kind === 'card_number');
  /** The groups of each card that stand in this run one after the other. */
  const cards = (run: Group[]): Group[][] => {
    if (run.length < 2) return [];
    const found: Group[][] = [];
    for (let i = 0; i < run.length; i++) {
      const next = CUTS.flatMap(({ at, whole }) => {
        let digits = run[i]?.digits ?? '';
        let k = i;
        while (k + 1 < run.length && at.has(digits.length)) digits += run[++k]?.digits ?? '';
        return k > i && digits.length === whole && isCard(digits) ? [k] : [];
      });
      if (next.length === 0) continue;
      const end = Math.max(...next);
      found.push(run.slice(i, end + 1));
      i = end;
    }
    return found;
  };
  const seen = new Set<Group>();
  const kind = 'card_number';
  const inRuns = runsOf(text, groups)
    .filter((run) => saysCard || !isLong(run))
    .flatMap(cards)
    .flatMap((card): Find[] => {
      const [first, last] = [card[0], card.at(-1)];
      for (const g of card) seen.add(g);
      return first === undefined || last === undefined ? [] : [{ start: first.start, end: last.end, kind }];
    });
  // A column of numbers with something beside it is a table far more often than a card.
  const hasSign = saysCard || CARD_SIGN.test(text);
  const inColumns = columnsOf(text, groups)
    .filter((column) => !isLong(column))
    .flatMap((column) => cards(column).filter((card) => hasSign || card.length === column.length))
    .flatMap((card): Find[] => {
      if (card.some((g) => seen.has(g))) return [];
      for (const g of card) seen.add(g);
      // What stands beside its rows stays.
      return card.map(({ start, end }, i) => ({ start, end, kind, more: i > 0 }));
    });
  return [...inRuns, ...inColumns];
}

/** Groups with nothing between them but what divides a number. */
function runsOf(text: string, groups: readonly Group[]): Group[][] {
  const runs: Group[][] = [];
  for (const g of groups) {
    const last = runs.at(-1)?.at(-1);
    if (last !== undefined && BETWEEN.test(text.slice(last.end, g.start))) runs.at(-1)?.push(g);
    else runs.push([g]);
  }
  return runs;
}

/**
 * The groups that stand under each other, whatever is beside them: "4111  EXP 12/28" over "1111  CVV 123". Of each line
 * those with which it begins, those with which it ends, and those at the same place in each.
 */
function columnsOf(text: string, groups: readonly Group[]): Group[][] {
  let next = 0;
  let from = 0;
  const lines = text.split('\n').map((line) => {
    const start = from;
    from += line.length + 1;
    const here: Group[] = [];
    for (let g = groups[next]; g !== undefined && g.start < from; g = groups[++next]) here.push(g);
    if (here.length === 0) return [];
    const runs = runsOf(text, here);
    const [first, last] = [runs[0] ?? [], runs.at(-1) ?? []];
    // A point before the first group or a sign behind the last one does not count.
    const isBare = (a: number, b: number): boolean => !/[\p{L}\d]/u.test(text.slice(a, b));
    return [
      isBare(start, first[0]?.start ?? start) ? first : [],
      isBare(last.at(-1)?.end ?? start, from - 1) ? last.toReversed() : [],
      ...piecesOf(line, start)
        .slice(1, PLACES)
        .map(
          (p) =>
            runs.map((r) => r.filter((g) => g.start >= p.start)).find((r) => r[0]?.start === p.start) ?? [],
        ),
    ];
  });
  const columns: Group[][] = [];
  for (let place = 0; place < PLACES + 1; place++)
    // One, two or three groups in each row; the last row can have fewer.
    for (const wide of [1, 2, 3]) {
      let column: Group[] = [];
      let apart = 0;
      for (const line of lines) {
        const row = (line[place] ?? []).slice(0, wide);
        // A date or the code of the card is no row of its number.
        if ((row[0]?.digits.length ?? 0) >= 4) {
          column.push(...(place === 1 ? row.toReversed() : row));
          apart = 0;
        } else if (column.length > 0 && ++apart > APART) {
          columns.push(column);
          column = [];
        }
      }
      columns.push(column);
    }
  return columns;
}

// -- What stands beside its name, or under it

const OF = String.raw`(?:[\p{L}\d'’-]{1,20}[ ]){0,3}?`;
const NAMES: readonly { kind: RedactKind; name: string }[] = [
  {
    kind: 'password',
    name: String.raw`${PASSWORD_WORD}|(?:wi-?fi|wireless|wlan|network|security|wpa[23]?(?:-psk)?|wep|pre-?shared) ?key|passkey|psk|(?:wlan|wi-?fi|netzwerk|sicherheits)-?schl(?:ü|ue)ssel`,
  },
  { kind: 'password', name: '(?<!(?:map|drop|location) )pin(?: (?:code|number))?' },
  { kind: 'api_key', name: SECRET_WORD },
  { kind: 'token', name: TOKEN_WORD },
];
/** A piece that is only the name of something: "New password", "WiFi Key:", "PIN (guest)". */
const NAMED = NAMES.map(({ kind, name }) => ({
  ...{ kind, isPin: name.includes('pin(') },
  whole: new RegExp(`^${OF}(?:${name})(?: \\([^()]{1,20}\\))? ?[:*]?$`, 'iu'),
  /** The name and what it names in one piece. */
  begins: new RegExp(`^${OF}(?:${name})(?: \\([^()]{1,20}\\))?[: ] ?(?=\\S)`, 'iu'),
}));
type Named = (typeof NAMED)[number];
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
    'sign log keep stay enable disable enabled disabled delete remove add done close search home profile privacy general',
    'advanced notifications devices sessions biometrics fingerprint keychain autofill passkeys passkey yubikey recovery',
    'language appearance storage payment billing subscription address phone website google apple facebook microsoft github',
    'thanks thank sure sorry great hello please',
    'vergessen anmelden abmelden weiter zurück speichern anzeigen ändern abbrechen bestätigen',
    'olvidaste olvidó olvidé mostrar ocultar continuar entrar iniciar guardar cambiar oublié afficher connexion continuer',
    'suivant modifier vergeten inloggen volgende opslaan wijzigen esqueceu esqueci salvar alterar dimenticata mostra accedi',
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

/** `alone`: under a name that has its line for itself, and so does what stands under it. */
type Near = 'beside' | 'alone' | 'below' | 'same';
/** Four to eight digits, also with a blank between them. */
const PIN = /^\d(?: ?\d){3,7}$/;
/** In some countries that is the code of a place, which has six digits. */
const isPostcode = (name: string, piece: string): boolean =>
  /pin code/i.test(name) && piece.replaceAll(' ', '').length === 6;
/** Whether a piece is what the name before it names. The further away, the more it has to look like a secret. */
function isValue(piece: string, near: Near, { kind, isPin }: Named, name: string): boolean {
  if (HAS_MARK.test(piece) || OTHER_NAME.test(piece)) return false;
  if (NAMED.some(({ whole }) => whole.test(piece))) return false;
  if (isPin) return PIN.test(piece) && !isPostcode(name, piece);
  const parts = piece.split(' ');
  if (!/[\p{L}\d]/u.test(piece) || parts.length > 8 || parts.some((s) => TELLS.test(s))) return false;
  if (kind !== 'password')
    return /[A-Za-z]/.test(piece) && /\d/.test(piece) && piece.replaceAll(' ', '').length >= 12;
  const [first = ''] = parts;
  if (parts.length > 1)
    return parts.some((s) => s.length >= 4 && isMixed(s) && !isWord(s)) || /^[\d -]{4,}$/.test(piece);
  if (first.length < 4 || isWord(first)) return false;
  if (near === 'beside' || near === 'alone') return true;
  // Among other pieces stand buttons and names as well, which begin with a capital.
  return isMixed(first) || /^\d{4,}$/.test(first) || (near === 'below' && /^\p{Ll}{4,}$/u.test(first));
}

interface Piece {
  text: string;
  start: number;
  end: number;
}
const piecesOf = (line: string, start: number): Piece[] =>
  [...line.matchAll(/\S+(?: \S+)*/g)].map((m) => ({
    ...{ text: m[0], start: start + m.index, end: start + m.index + m[0].length },
  }));
/** The piece at this place; of "4  8  2  1", in which each digit is one, all together. */
function pieceAt(row: readonly Piece[] | undefined, place: number): Piece | undefined {
  const first = row?.[place];
  if (row === undefined || first === undefined || !/^\d$/.test(first.text)) return first;
  const others = row.slice(place);
  const end = others.findIndex((p) => !/^\d$/.test(p.text));
  const all = end < 0 ? others : others.slice(0, end);
  return { text: all.map((p) => p.text).join(' '), start: first.start, end: all.at(-1)?.end ?? first.end };
}
const isName = (p: Piece): boolean =>
  OTHER_NAME.test(p.text) || NAMED.some(({ whole }) => whole.test(p.text));

function namedIn(text: string): Find[] {
  let at = 0;
  /** So many lines with the word of a button stand up to here. */
  let buttons = 0;
  const rows = text.split('\n').flatMap((line) => {
    const pieces = piecesOf(line, at);
    at += line.length + 1;
    if (pieces.length === 0) return [];
    if (pieces.some((p) => p.text.split(' ').some(isWord))) buttons += 1;
    return [{ pieces, isNames: pieces.every(isName), buttons }];
  });
  const found: Find[] = [];
  const take = (p: Piece | undefined, near: Near, named: Named, name: string): boolean => {
    if (p === undefined || !isValue(p.text, near, named, name)) return false;
    found.push({ start: p.start, end: p.end, kind: named.kind });
    return true;
  };
  /** So many names stand under each other right above this row, each alone on its line. */
  let above = 0;
  for (const [r, { pieces, isNames }] of rows.entries()) {
    for (const [c, piece] of pieces.entries()) {
      const name = NAMED.find(({ whole }) => whole.test(piece.text));
      if (name === undefined) {
        // "Password Tr0ub4dor" as one piece.
        for (const one of NAMED) {
          const [begin = ''] = one.begins.exec(piece.text) ?? [];
          if (begin === '') continue;
          const rest = { ...piece, text: piece.text.slice(begin.length), start: piece.start + begin.length };
          if (take(rest, 'same', one, begin)) break;
        }
        continue;
      }
      if (take(pieceAt(pieces, c + 1), 'beside', name, piece.text)) continue;
      // The heads of a table: every row under them, up to the next heads.
      if (pieces.length > 1 && isNames) {
        for (let down = r + 1; ; down++) {
          const under = rows[down];
          if (under?.pieces.length !== pieces.length || under.isNames) break;
          take(under.pieces[c], 'beside', name, piece.text);
        }
        continue;
      }
      // Under it; or, where names stand under each other, as far under them as it stands among them.
      for (const down of above === 0 ? [1] : [1 + above, 1]) {
        const under = rows[r + down]?.pieces;
        // Between a name and its value stand the other values, and no button.
        const isForm = rows[r + down - 1]?.buttons === rows[r]?.buttons;
        const isAlone = pieces.length === 1 && under?.length === 1 && isForm;
        // A longer piece is a sentence, and what follows it a sentence or an answer.
        const near = piece.text.split(' ').length > 2 ? 'same' : isAlone ? 'alone' : 'below';
        if (take(pieceAt(under, under?.[c] === undefined ? 0 : c), near, name, piece.text)) break;
      }
    }
    above = pieces.length === 1 && isNames ? above + 1 : 0;
  }
  return found;
}

// -- The version of the check

/** All that `judge` calls and reads here, for its version. A test looks that nothing is missing. */
export const JUDGE_PARTS = {
  ...{ cardsIn, runsOf, columnsOf, BETWEEN, CUTS, TABLE, CARD_WORD, CARD_SIGN, APART, PLACES },
  ...{ namedIn, NAMED, OTHER_NAME, BUTTONS, isWord, isMixed, TELLS, HAS_MARK, PIN, isPostcode, isValue },
  ...{ piecesOf, pieceAt, isName },
};
/** Raised by whoever changes how the redactor searches (`pattern-redactor.ts`), which is not among the parts. */
const SEARCH = 1;
const written = (v: unknown): unknown =>
  v instanceof Set
    ? [...(v as Set<unknown>)]
    : v instanceof RegExp || typeof v === 'function'
      ? String(v)
      : Array.isArray(v)
        ? v.map(written)
        : typeof v === 'object' && v !== null
          ? Object.entries(v).map(([name, x]) => [name, written(x)])
          : v;
/** What a verdict was reached with. One of another version is reached again. */
export const JUDGE_VERSION = createHash('sha256')
  .update(JSON.stringify(written([SEARCH, judge, JUDGE_PARTS, PATTERNS, PATTERN_PARTS, CODE_PARTS])))
  .digest('hex')
  .slice(0, 16);
