/**
 * A trial of what code alone can recognise in the owner's own words, before anything is stored or sent to a model.
 * Three steps, in this order:
 *
 * 1. forms that prove themselves (a check digit, a prefix, a fixed layout), with the redactor the daemon already has;
 * 2. a word that names a secret ("password", "door code", "IBAN") and the value that follows it;
 * 3. a pair, as people write a login: `name / value`, an address and a value, a message that is one value.
 *
 * `suspect` says, for a message in which nothing was found, whether it holds anything that a second reader should see.
 * Nothing here ships: lane L80 builds the product version against the same set.
 */
import { PatternRedactor } from '../../daemon/src/redact/pattern-redactor.ts';

export type Kind =
  | 'login'
  | 'card'
  | 'identity'
  | 'bank'
  | 'wifi'
  | 'code'
  | 'licence'
  | 'key'
  | 'recovery'
  | 'note'
  | 'one_time_code';
export interface Span {
  start: number;
  end: number;
  kind: Kind;
  by: 'form' | 'word' | 'pair' | 'net';
}

interface Token {
  text: string;
  start: number;
  end: number;
}

const redactor = new PatternRedactor();

const tokens = (text: string): Token[] =>
  [...text.matchAll(/\S+/g)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));

/** The two-letter swaps, slips and missing letters of fast typing. */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [
    i,
    ...Array<number>(b.length).fill(0),
  ]);
  for (let k = 0; k <= b.length; k++) d[0]![k] = k;
  for (let i = 1; i <= a.length; i++) {
    for (let k = 1; k <= b.length; k++) {
      const cost = a[i - 1] === b[k - 1] ? 0 : 1;
      d[i]![k] = Math.min(d[i - 1]![k]! + 1, d[i]![k - 1]! + 1, d[i - 1]![k - 1]! + cost);
      if (i > 1 && k > 1 && a[i - 1] === b[k - 2] && a[i - 2] === b[k - 1]) {
        d[i]![k] = Math.min(d[i]![k]!, d[i - 2]![k - 2]! + 1);
      }
    }
  }
  return d[a.length]![b.length]!;
}

const bare = (s: string): string => s.toLowerCase().replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');

const PASSWORD_WORDS = new Set([
  ...['password', 'passwd', 'pass', 'pw', 'pwd', 'passwort', 'kennwort', 'contraseña', 'contrasena'],
  ...['senha', 'wachtwoord', 'passe', 'paswd'],
]);
function isPasswordWord(word: string): boolean {
  const w = word.replace(/0/g, 'o');
  if (PASSWORD_WORDS.has(w)) return true;
  return (
    w.length >= 6 && w.length <= 10 && w.startsWith('p') && w.endsWith('d') && distance(w, 'password') <= 2
  );
}

/** What the value after a word looks like. */
type Want = 'word' | 'number' | 'id' | 'key' | 'phrase';
interface Cue {
  kind: Kind;
  want: Want;
}

const CUES: readonly [RegExp, Cue][] = [
  [/^(?:passcodes?|pincode|pin|puk|unlock)$/, { kind: 'code', want: 'number' }],
  [/^(?:cvv2?|cvc2?|cid)$/, { kind: 'card', want: 'number' }],
  [
    /^(?:alarm|door|gate|garage|lockbox|locker|mailbox|safe|combo|combination|entry|disarm|voicemail)$/,
    { kind: 'code', want: 'number' },
  ],
  [/^(?:code|codes|opens)$/, { kind: 'code', want: 'number' }],
  [/^(?:ssn|social)$/, { kind: 'identity', want: 'number' }],
  [/^(?:passport|pasport|licen[cs]e|steuer-id|traveler|traveller)$/, { kind: 'identity', want: 'id' }],
  [/^(?:iban)$/, { kind: 'bank', want: 'id' }],
  [/^(?:routing|sort|acct|account|customer|insurance|tax|id)$/, { kind: 'bank', want: 'number' }],
  [/^(?:key|keys|token|tokens|secret|serial)$/, { kind: 'key', want: 'key' }],
  [/^(?:passphrase|phrase)$/, { kind: 'recovery', want: 'phrase' }],
  [/^(?:wifi|wi-fi|wify|wlan|hotspot)$/, { kind: 'wifi', want: 'key' }],
  [/^(?:login|loggin|log-in|logon)$/, { kind: 'login', want: 'key' }],
  [/^(?:question|maiden)$/, { kind: 'note', want: 'word' }],
];
const FUZZY: readonly [string, Cue][] = [
  ['alarm', { kind: 'code', want: 'number' }],
  ['garage', { kind: 'code', want: 'number' }],
  ['passport', { kind: 'identity', want: 'id' }],
  ['social', { kind: 'identity', want: 'number' }],
];

function cueOf(word: string): Cue | undefined {
  if (isPasswordWord(word)) return { kind: 'login', want: 'word' };
  for (const [name, cue] of CUES) if (name.test(word)) return cue;
  for (const [name, cue] of FUZZY) if (word.length >= 5 && distance(word, name) === 1) return cue;
  return undefined;
}

const NUMBER_WORDS = new Set([
  ...[
    'zero',
    'oh',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
    'twelve',
  ],
  ...[
    'thirteen',
    'fourteen',
    'fifteen',
    'sixteen',
    'seventeen',
    'eighteen',
    'nineteen',
    'twenty',
    'thirty',
    'forty',
  ],
  ...['fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'double', 'triple'],
]);
/** How people say the signs, and the letters between them. */
const SPOKEN_SIGNS = new Set([
  ...[
    'dash',
    'star',
    'pound',
    'hash',
    'dot',
    'at',
    'capital',
    'underscore',
    'exclamation',
    'point',
    'left',
    'right',
  ],
]);
const isSpoken = (w: string): boolean => NUMBER_WORDS.has(w) || SPOKEN_SIGNS.has(w) || /^[a-z]$/.test(w);

/** Words between the name of a secret and its value. */
const LINK =
  /^(?:is|are|was|to|its|it's|it’s|ist|es|est|sind|=|:|->|-|–|—|now|reads|with|no|nr|number|num|#)$/;
/** After "the password is": words that say something about it and are not it. */
const NOT_A_VALUE = new Set([
  ...[
    'wrong',
    'required',
    'the',
    'same',
    'not',
    'on',
    'in',
    'at',
    'expired',
    'reset',
    'field',
    'manager',
    'strong',
  ],
  ...[
    'never',
    'again',
    'too',
    'broken',
    'missing',
    'a',
    'an',
    'my',
    'your',
    'for',
    'of',
    'and',
    'or',
    'that',
    'this',
  ],
  ...[
    'what',
    'when',
    'where',
    'how',
    'why',
    'to',
    'if',
    'so',
    'but',
    'still',
    'working',
    'weak',
    'old',
    'new',
    'it',
  ],
  ...[
    'done',
    'slow',
    'stuck',
    'late',
    'here',
    'there',
    'correct',
    'incorrect',
    'invalid',
    'valid',
    'changed',
  ],
  ...[
    'every',
    'with',
    'by',
    'from',
    'like',
    'please',
    'later',
    'needed',
    'empty',
    'undefined',
    'optional',
    'safe',
  ],
  ...[
    'heavy',
    'full',
    'open',
    'closed',
    'ready',
    'fine',
    'ok',
    'okay',
    'gone',
    'lost',
    'forgotten',
    'unknown',
  ],
]);
/** The word after makes it another thing: a licence plate, a code review. */
const OTHER_AFTER = new Set([
  'plate',
  'review',
  'sale',
  'renewal',
  'reset',
  'manager',
  'page',
  'field',
  'base',
  'drop',
]);
/** The word before makes the number a reference: an employee ID, an error code. */
const OTHER_BEFORE = new Set([
  ...[
    'employee',
    'meeting',
    'order',
    'ticket',
    'case',
    'user',
    'tracking',
    'booking',
    'student',
    'transaction',
  ],
  ...[
    'reference',
    'product',
    'model',
    'device',
    'session',
    'call',
    'event',
    'invoice',
    'area',
    'zip',
    'post',
  ],
  ...[
    'postal',
    'error',
    'exit',
    'status',
    'country',
    'promo',
    'discount',
    'coupon',
    'voucher',
    'dress',
    'qr',
  ],
  ...['bar', 'source', 'flight', 'confirmation', 'part', 'po'],
]);
/** Where the value ends when it was spoken. */
const ENDS = new Set([
  ...[
    'all',
    'no',
    'and',
    'then',
    'please',
    "don't",
    'dont',
    'for',
    "that's",
    'thats',
    'yesterday',
    'expires',
    'security',
  ],
  ...[
    'in',
    'if',
    'so',
    'she',
    'he',
    'they',
    'we',
    'i',
    'never',
    'now',
    'which',
    'when',
    'routing',
    'password',
    'code',
  ],
]);

const hasDigit = (s: string): boolean => /\d/.test(s);
const hasInnerCapital = (s: string): boolean => /[a-z][A-Z]/.test(s);
const hasSign = (s: string): boolean => /[!#$%^&*_+=?~-]/.test(s.slice(1));
/** A word of a sentence: letters, with at most a capital at its start and a mark at its end. */
const isPlain = (s: string): boolean => /^["'(]?\p{Lu}?\p{Ll}*['’]?\p{Ll}*[.,;:!?)"']*$/u.test(s);
/** Things that look odd and open nothing. */
const isOther = (s: string): boolean =>
  /:\/\/|^www\.|^[\w.+-]+@[\w-]+\.[\w.]+[.,;:]?$|\.(?:pdf|docx?|xlsx?|png|jpe?g|txt|md|ts|js|json|csv|zip)\W?$/i.test(
    s,
  ) ||
  /^[\w.-]+@\d/.test(s) ||
  /^[\da-f]{8}-[\da-f]{4}-/i.test(s) ||
  /^(?:process\.|--|\$|#)[A-Za-z]/.test(s) ||
  /^[a-z]+(?:[-_/][a-z0-9]+)*[-/][a-z0-9-]+$/.test(s) ||
  /^v?\d+(?:\.\d+){1,3}$/.test(s) ||
  /[()[\]{}<>"]/.test(s);
/** Made to be a secret: letters with digits, and a sign or a capital inside. */
const isStrong = (raw: string): boolean => {
  const s = trim(raw);
  return (
    s.length >= 8 &&
    !isOther(s) &&
    /\p{L}/u.test(s) &&
    hasDigit(s) &&
    (hasInnerCapital(s) || /[!#$%^&*+=?~]/.test(s))
  );
};
/** Not a word of a sentence. */
const isOdd = (raw: string): boolean => {
  const s = trim(raw);
  return s.length >= 4 && !isOther(s) && !isPlain(s) && (hasDigit(s) || hasInnerCapital(s) || hasSign(s));
};

/** A value without the marks of the sentence around it. A mark that passwords use stays. */
function trim(s: string): string {
  return s.replace(/^[("'“„]+/, '').replace(/[,.;:)"'”]+$/, '');
}
function trimmed(t: Token): Token {
  const inner = trim(t.text);
  const start = t.start + t.text.indexOf(inner);
  return { text: inner, start, end: start + inner.length };
}
const endsClause = (t: Token): boolean => /[.;!?]$/.test(t.text) && !/\d[.]\d/.test(t.text);
const endsMark = (t: Token): boolean => /[.,;!?)]$/.test(t.text);

const isNumber = (s: string): boolean =>
  /^[#*]?\d[\d-]*[#*]?$/.test(trim(s)) && trim(s).replace(/\D/g, '').length >= 3;
const isShortNumber = (s: string): boolean => /^\d{1,4}$/.test(trim(s));

/** What makes a number a size, a sum or a time. */
const UNIT =
  /^(?:mm|cm|m|km|kg|g|grams?|dollars?|euros?|eur|usd|gbp|percent|%|minutes?|mins?|hours?|days?|weeks?|people|items?|units?|by|x|am|pm|o'clock)$/;
const BEFORE_A_TIME = /^(?:for|at|by|in|around|until|till|before|after)$/;
function isMeasure(list: readonly Token[], from: number, to: number): boolean {
  return UNIT.test(bare(list[to + 1]?.text ?? '')) || BEFORE_A_TIME.test(bare(list[from - 1]?.text ?? ''));
}

/** Text as speech gives it: no digit, no capital, no mark. */
const isDictated = (text: string): boolean => !/[\dA-Z.,:;/=]/.test(text);

/** Reads the value that follows the word at `at`. */
function valueAfter(list: readonly Token[], at: number, cue: Cue, dictated: boolean): Token | undefined {
  let linked = false;
  /** After "is the", "is wrong": only something that is no word of a sentence can still be the value. */
  let soft = false;
  for (let i = at + 1; i < list.length && i <= at + 9; i++) {
    const t = list[i]!;
    const word = bare(t.text);
    if (/[:=]$/.test(list[i - 1]!.text)) linked = true;
    if (LINK.test(t.text.toLowerCase()) || LINK.test(word)) {
      linked = true;
      continue;
    }
    // Digits, alone or in groups: "4471", "24-08-16", "QQ 12 34 56 C".
    if (cue.want === 'number' || cue.want === 'id') {
      if (
        isNumber(t.text) ||
        (cue.want === 'id' && hasDigit(t.text) && trim(t.text).length >= 6 && !isOther(trim(t.text)))
      ) {
        let last = i;
        while (
          last + 1 < list.length &&
          /^[\dA-Z]{1,6}[,.;]?$/.test(list[last + 1]!.text) &&
          !endsMark(list[last]!)
        ) {
          if (!hasDigit(list[last + 1]!.text) && list[last + 1]!.text.length > 1) break;
          last++;
        }
        if (isMeasure(list, i, last)) return undefined;
        return span(list, i, last);
      }
      if (/^[A-Z]{2}$/.test(t.text) && isShortNumber(list[i + 1]?.text ?? '')) {
        let last = i + 1;
        while (last + 1 < list.length && /^[\dA-Z]{1,4}[,.;]?$/.test(list[last + 1]!.text)) last++;
        return span(list, i, last);
      }
      if (isShortNumber(t.text) && isShortNumber(list[i + 1]?.text ?? '') && !endsMark(t)) {
        let last = i + 1;
        while (last + 1 < list.length && isShortNumber(list[last + 1]!.text) && !endsMark(list[last]!))
          last++;
        return span(list, i, last);
      }
    }
    // Spoken: "four four seven one", "x one two three", "star two two five eight".
    const startsSpoken =
      NUMBER_WORDS.has(word) ||
      SPOKEN_SIGNS.has(word) ||
      (/^[a-z]$/.test(word) && isSpoken(bare(list[i + 1]?.text ?? '')));
    if (startsSpoken && cue.want !== 'key' && !soft) {
      const last = spokenRun(list, i);
      if (cue.want === 'word' || cue.want === 'phrase')
        return span(list, i, dictated ? wordRun(list, last, true) : last);
      if (last - i >= 2) return span(list, i, last);
    }
    if (cue.want === 'key' && isOdd(t.text) && trim(t.text).length >= 6) return trimmed(t);
    if (cue.want === 'word' || cue.want === 'phrase') {
      if (isOdd(t.text)) return trimmed(t);
      const taken =
        NOT_A_VALUE.has(word) ||
        word === '' ||
        cueOf(word) !== undefined ||
        !/^[\p{L}\d'’-]+$/u.test(trim(t.text));
      if (cue.want === 'phrase' && linked && !soft) {
        const last = wordRun(list, i, true);
        if (last - i >= 2) return span(list, i, last);
      }
      const linkAhead = list
        .slice(i + 1, i + 7)
        .some((x) => LINK.test(bare(x.text)) && !/^(?:to|with|no)$/.test(bare(x.text)));
      if (!soft && !taken && (linked || (dictated && !linkAhead))) {
        const last = wordRun(list, i, dictated);
        // Spoken without "is": only a run that holds a number or the name of a sign is a value.
        const spoken = list
          .slice(i, last + 1)
          .some((x) => NUMBER_WORDS.has(bare(x.text)) || SPOKEN_SIGNS.has(bare(x.text)));
        if (linked || spoken) return span(list, i, last);
      }
      if (linked && taken) soft = true;
    }
    if (cue.want === 'number' && linked && isOdd(t.text) && hasDigit(t.text)) return trimmed(t);
    if (endsClause(t)) return undefined;
  }
  return undefined;
}

const span = (list: readonly Token[], from: number, to: number): Token => {
  const [a, b] = [trimmed(list[from]!), trimmed(list[to]!)];
  return { text: '', start: a.start, end: b.end };
};

/** How far a spoken value runs: number words, the names of signs and single letters. */
function spokenRun(list: readonly Token[], from: number): number {
  let last = from;
  while (last + 1 < list.length && isSpoken(bare(list[last + 1]!.text)) && !endsClause(list[last]!)) last++;
  return last;
}
/**
 * A value of several plain words runs to the end of its clause, or to a word that starts something else. Without
 * `whole`, one plain word with nothing spoken after it stays one word.
 */
function wordRun(list: readonly Token[], from: number, whole = false): number {
  let last = from;
  while (
    last + 1 < list.length &&
    last - from < 14 &&
    !endsClause(list[last]!) &&
    !/,$/.test(list[last]!.text)
  ) {
    const next = bare(list[last + 1]!.text);
    if (ENDS.has(next) || (!isSpoken(next) && !/^\p{Ll}+$/u.test(next)) || cueOf(next) !== undefined) break;
    last++;
  }
  const spoken = list.slice(from + 1, last + 1).some((t) => isSpoken(bare(t.text)));
  return whole || spoken || last - from >= 2 ? last : from;
}

function ibanOk(raw: string): boolean {
  const s = raw.replace(/\s/g, '');
  if (s.length < 15 || s.length > 34) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rest = 0;
  for (const c of moved) {
    const v = /\d/.test(c) ? c : String(c.charCodeAt(0) - 55);
    for (const digit of v) rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest === 1;
}

function luhn(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  let sum = 0;
  for (const [i, c] of [...digits].reverse().entries()) {
    const d = Number(c) * (i % 2 === 1 ? 2 : 1);
    sum += d > 9 ? d - 9 : d;
  }
  return sum % 10 === 0;
}

/** Step 1: forms that prove themselves. */
function forms(text: string): Span[] {
  const found: Span[] = [];
  const add = (m: RegExpExecArray | RegExpMatchArray, kind: Kind, group = 0): void => {
    const value = m[group] ?? '';
    const start = (m.index ?? 0) + m[0].indexOf(value);
    found.push({ start, end: start + value.length, kind, by: 'form' });
  };
  for (const m of text.matchAll(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g)) {
    if (ibanOk(m[0])) add(m, 'bank');
  }
  for (const m of text.matchAll(/(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/g)) add(m, 'identity');
  // A card in the grouping of its scheme. The redactor reads on into a digit that follows and then fails the check.
  for (const m of text.matchAll(
    /(?<![\w-])(?:3[47]\d{2}[ -]?\d{6}[ -]?\d{5}|\d{4}(?:[ -]?\d{4}){3})(?![\w-]|[ -]?\d{5})/g,
  )) {
    if (luhn(m[0])) add(m, 'card');
  }
  for (const m of text.matchAll(/(?<![\w-])[A-Z0-9]{4,6}(?:-[A-Z0-9]{4,6}){2,6}(?![\w-])/g)) {
    if (/[A-Z]/.test(m[0])) add(m, 'licence');
  }
  for (const m of text.matchAll(/(?<!\w)[A-Z0-9<]{30,44}(?!\w)/g))
    if (m[0].includes('<<')) add(m, 'identity');
  for (const m of text.matchAll(/\bWIFI:[^\n]*?;P:([^;\n]+);/g)) add(m, 'wifi', 1);
  for (const m of text.matchAll(/\botpauth:\/\/[^\s]*?[?&]secret=([A-Z2-7]{16,})/gi)) add(m, 'recovery', 1);
  // A card as it is spoken: thirteen to nineteen digit words that pass the check.
  const digit: Record<string, string> = {
    ...{ zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5' },
    ...{ six: '6', seven: '7', eight: '8', nine: '9' },
  };
  const said = /\b(?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b[ ,-]*){13,19}/g;
  for (const m of text.matchAll(said)) {
    const run = m[0].trimEnd();
    const digits = run
      .split(/[ ,-]+/)
      .map((w) => digit[w] ?? '')
      .join('');
    if (luhn(digits)) found.push({ start: m.index, end: m.index + run.length, kind: 'card', by: 'form' });
  }
  // Twelve or more words after "seed phrase" or "recovery phrase".
  for (const m of text.matchAll(
    /\b(?:seed|recovery|mnemonic) phrase\W{1,3}((?:[a-z]{3,8} ){11,23}[a-z]{3,8})\b/g,
  )) {
    add(m, 'recovery', 1);
  }
  return found;
}

/** Beside a card number: the date it ends and the three or four digits on it. */
function cardParts(text: string, card: Span): Span[] {
  const found: Span[] = [];
  const after = text.slice(card.end, card.end + 80);
  const date = /(?<![\d/])(?:0[1-9]|1[0-2]) ?\/ ?(?:\d{4}|\d{2})(?![\d/])/.exec(after);
  let from = 0;
  if (date !== null) {
    found.push({
      start: card.end + date.index,
      end: card.end + date.index + date[0].length,
      kind: 'card',
      by: 'form',
    });
    from = date.index + date[0].length;
  }
  const digits = /^[^\d\n]{0,24}?(?<!\d)(\d{3,4})(?![\d/-])/.exec(after.slice(from));
  if (digits !== null) {
    const start = card.end + from + digits[0].length - digits[1]!.length;
    found.push({ start, end: start + digits[1]!.length, kind: 'card', by: 'form' });
  }
  return found;
}

/** The sentence that holds this word is a question, and nothing in it is given with a colon. */
function asks(list: readonly Token[], at: number): boolean {
  for (let i = at; i < list.length; i++) {
    if (/[:=]$/.test(list[i]!.text)) return false;
    if (/[.!?]$/.test(list[i]!.text)) return list[i]!.text.endsWith('?');
  }
  return false;
}

/** Step 2: a word that names a secret, and the value after it. */
function words(text: string, list: readonly Token[]): Span[] {
  const found: Span[] = [];
  const dictated = isDictated(text);
  for (const [i, t] of list.entries()) {
    const cue = cueOf(bare(t.text));
    if (cue === undefined) continue;
    if (OTHER_AFTER.has(bare(list[i + 1]?.text ?? '')) || OTHER_BEFORE.has(bare(list[i - 1]?.text ?? '')))
      continue;
    if (asks(list, i)) continue;
    const value = valueAfter(list, i, cue, dictated);
    if (value !== undefined) found.push({ start: value.start, end: value.end, kind: cue.kind, by: 'word' });
    // "use X as the password", "X, that's the password": the value stands before its word.
    else if (cue.want === 'word') {
      const before = list.slice(Math.max(0, i - 6), i).findLast((b) => isStrong(b.text));
      if (before !== undefined) {
        const v = trimmed(before);
        found.push({ start: v.start, end: v.end, kind: cue.kind, by: 'word' });
      }
    }
  }
  // A list of codes: every further one of the same form belongs to it.
  if (/\b(?:backup|recovery|2fa|two[- ]factor) codes?\b/i.test(text)) {
    for (const m of text.matchAll(
      /(?<![\w-])(?:\d{4} \d{4}|\d{6,10}|[a-z0-9]{4,5}-[a-z0-9]{4,5})(?![\w-])/g,
    )) {
      found.push({ start: m.index, end: m.index + m[0].length, kind: 'recovery', by: 'word' });
    }
  }
  // A list of short codes after their words: "Door 2580, alarm 9921, safe 24-08-16".
  return found;
}

/** After `name /`: anything with a digit or a sign in it that is no word, address or file. */
const isPairValue = (raw: string): boolean => {
  const s = trim(raw);
  return (
    s.length >= 6 &&
    !isPlain(s) &&
    (hasDigit(s) || hasSign(s) || hasInnerCapital(s)) &&
    !/:\/\/|@|\.\w{2,4}$/.test(s)
  );
};

/** Step 3: a login as people write it, with nothing that names it. */
function pairs(list: readonly Token[]): Span[] {
  const found: Span[] = [];
  const take = (t: Token): void => {
    const v = trimmed(t);
    found.push({ start: v.start, end: v.end, kind: 'login', by: 'pair' });
  };
  for (const [i, t] of list.entries()) {
    const next = list[i + 1];
    if (next === undefined) continue;
    // `name / value`, and `name : value` after an address.
    if (/^[/|]$/.test(t.text) && i > 0 && isPairValue(next.text)) take(next);
    if (t.text === ':' && i > 0 && /@/.test(list[i - 1]!.text) && isOdd(next.text)) take(next);
    // An address or a name, and then a value made to be a secret.
    if (/^[\w.+-]+@[\w-]+\.[\w.]+$/.test(t.text) && isStrong(next.text)) take(next);
    if (/^(?:and|with)$/.test(t.text) && isStrong(next.text) && i + 2 === list.length) take(next);
  }
  // A message that is one value, or "it's X", "new one is X".
  const last = list.at(-1);
  if (last !== undefined && list.length <= 4 && isStrong(last.text)) {
    const lead = list.slice(0, -1).map((t) => bare(t.text));
    if (lead.every((w) => /^(?:it's|its|it’s|it|is|new|one|the|now|use|try)$/.test(w))) take(last);
  }
  return found;
}

function merge(found: readonly Span[]): Span[] {
  const sorted = [...found].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Span[] = [];
  for (const f of sorted) {
    const last = out.at(-1);
    if (last !== undefined && f.start < last.end) last.end = Math.max(last.end, f.end);
    else out.push({ ...f });
  }
  return out;
}

/** Everything code takes out of a message, in the order of the text. */
export function recognise(text: string): Span[] {
  const list = tokens(text);
  const net: Span[] = redactor
    .redact(text)
    // The redactor takes the name of a function for a value: `password = input(...)`. Lane L80 corrects it there.
    .edits.filter((e) => text[e.end] !== '(' && text[e.end - 1] !== '(')
    // It also takes a word about the value for the value: `password: required`. The same lane corrects that.
    .filter((e) => !NOT_A_VALUE.has(text.slice(e.start, e.end).toLowerCase()))
    .map((e) => {
      const part = text.slice(e.start, e.end);
      return { start: e.start, end: e.end, kind: /^\d[\d -]{11,}$/.test(part) ? 'card' : 'key', by: 'net' };
    });
  const formed = forms(text);
  const cards = [...net, ...formed].filter((s) => s.kind === 'card').flatMap((c) => cardParts(text, c));
  const found = merge([...formed, ...words(text, list), ...pairs(list), ...cards, ...net]);
  if (found.length === 0) return found;
  // Where one secret stands, another value that was made to be a secret is one too.
  const company = list
    .filter((t) => isStrong(t.text) && !found.some((f) => f.start < t.end && t.start < f.end))
    .map((t): Span => {
      const { start, end } = trimmed(t);
      return { start, end, kind: 'login', by: 'pair' };
    });
  return merge([...found, ...company]);
}

/** What only the redactor's rule for sign-in codes found: such a value would be dropped, not kept. */
export function onlyAsCode(text: string): Span[] {
  const mine = merge([...forms(text), ...words(text, tokens(text)), ...pairs(tokens(text))]);
  const { edits } = redactor.redact(text);
  return edits
    .filter((e) => !mine.some((m) => m.start <= e.start && m.end >= e.end))
    .filter(
      (e) =>
        /^\d[\d ,;/-]{2,}$/.test(text.slice(e.start, e.end)) &&
        text.slice(e.start, e.end).replace(/\D/g, '').length <= 10,
    )
    .map((e) => ({ start: e.start, end: e.end, kind: 'one_time_code' as const, by: 'net' as const }));
}

/** A message in which nothing was found, but which a second reader should see before a provider does. */
export function suspect(text: string): boolean {
  const list = tokens(text);
  if (list.some((t) => isStrong(t.text))) return true;
  const named = list.some((t) => cueOf(bare(t.text)) !== undefined);
  const odd = list.some((t) => isOdd(t.text) || isNumber(t.text) || NUMBER_WORDS.has(bare(t.text)));
  return named && odd;
}
