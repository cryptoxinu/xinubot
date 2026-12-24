import { ABOUT_A_VALUE } from '../redact/patterns.ts';
import {
  type Cue,
  BY_MEANS_OF,
  ENDS,
  LINK,
  OTHER_AFTER,
  OTHER_BEFORE,
  OTHER_BETWEEN,
  SAID_OF_IT,
  STILL,
  cueOf,
  isPasswordWord,
} from './cues.ts';
import type { Found, Kind } from './kinds.ts';
import {
  asks,
  before,
  dialAt,
  givenInQuestion,
  isAboutTheLock,
  isClockOrSize,
  isMeasure,
  isMyPassword,
  isNumberOfAnother,
  others,
  saysWhere,
} from './locks.ts';
import {
  type Token,
  NUMBER_WORDS,
  SPOKEN_SIGNS,
  bare,
  endsClause,
  endsMark,
  hasDigit,
  isAddress,
  isDictated,
  isNumber,
  isOdd,
  isOther,
  isPairValue,
  isPlain,
  isShortNumber,
  isSpoken,
  isStrong,
  isUnmistakable,
  onlyNumber,
  span,
  trim,
  trimmed,
} from './text.ts';

/** Words that say something of a password and are none. */
const isAbout = (word: string): boolean => ABOUT_A_VALUE.has(word) || SAID_OF_IT.has(word);

/** Digits, alone or in groups: "4471", "24-08-16", "QQ 12 34 56 C". `null` when they are a size or a time. */
function digitsAt(list: readonly Token[], i: number, cue: Cue): Token | null | undefined {
  const { want } = cue;
  const t = list[i]!;
  let last = i;
  const long = want === 'id' && hasDigit(t.text) && trim(t.text).length >= 6 && !isOther(trim(t.text));
  if (isNumber(t.text) || long) {
    while (/^[\dA-Z]{1,6}[,.;]?$/.test(list[last + 1]?.text ?? '') && !endsMark(list[last]!)) {
      if (!hasDigit(list[last + 1]!.text) && list[last + 1]!.text.length > 1) break;
      last++;
    }
    return isMeasure(list, i, last, cue) ? null : span(list, i, last);
  }
  if (/^[A-Z]{2}$/.test(t.text) && isShortNumber(list[i + 1]?.text ?? '')) {
    last = i + 1;
    while (/^[\dA-Z]{1,4}[,.;]?$/.test(list[last + 1]?.text ?? '')) last++;
    return span(list, i, last);
  }
  if (isShortNumber(t.text) && isShortNumber(list[i + 1]?.text ?? '') && !endsMark(t)) {
    last = i + 1;
    while (isShortNumber(list[last + 1]?.text ?? '') && !endsMark(list[last]!)) last++;
    return span(list, i, last);
  }
  return undefined;
}

/** Reads the value that follows the word at `at`. */
function valueAfter(list: readonly Token[], at: number, cue: Cue, dictated: boolean): Token | undefined {
  const [name, next] = [list[at]!, list[at + 1]];
  const short = /['’]s$/.test(name.text) && !/^[ld]['’]/i.test(name.text);
  // "The alarm's 9034", "the password's quokka": not "the password's strength is low".
  const alone = next !== undefined && (endsClause(next) || at + 2 === list.length);
  const figures = next !== undefined && (isNumber(next.text) || NUMBER_WORDS.has(bare(next.text)));
  let linked = short && (cue.want === 'number' ? figures : alone);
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
    // "Should be pelican", "is still pelican". What it must be or has to be is a rule.
    if (word === 'be') {
      if (
        /^(?:should|will|would|to)$/.test(bare(list[i - 1]!.text)) &&
        !/^(?:has|have|needs?|ought)$/.test(bare(list[i - 2]?.text ?? ''))
      )
        linked = true;
      else soft = true;
      continue;
    }
    if (linked && STILL.test(word)) continue;
    if (cue.want === 'number') {
      if (BY_MEANS_OF.test(word)) {
        linked = true;
        continue;
      }
      if (OTHER_BETWEEN.has(word) || isClockOrSize(t.text)) return undefined;
      if (cue.place === true && linked && saysWhere(list, i)) return undefined;
      if (hasDigit(t.text) && isNumberOfAnother(list, i)) continue;
      const dial = linked && cue.kind === 'code' ? dialAt(list, i) : undefined;
      if (dial !== undefined && !isMeasure(list, i, dial, cue)) return span(list, i, dial);
      if (isNumber(t.text) && cue.linked === true && !linked) return undefined;
      if (isNumber(t.text) && cue.place === true && isAboutTheLock(list, at, i, linked)) return undefined;
    }
    if (cue.want === 'number' || cue.want === 'id') {
      const digits = digitsAt(list, i, cue);
      if (digits !== undefined) return digits ?? undefined;
    }
    // Spoken: "four four seven one", "x one two three", "star two two five eight".
    const startsSpoken =
      NUMBER_WORDS.has(word) ||
      SPOKEN_SIGNS.has(word) ||
      (/^[a-z]$/.test(word) && isSpoken(bare(list[i + 1]?.text ?? '')));
    const last = spokenRun(list, i);
    // "The password at Kim's": the name of a sign alone is a word of the sentence.
    if (startsSpoken && cue.want !== 'key' && !soft && (last > i || NUMBER_WORDS.has(word))) {
      if (cue.want === 'word' || cue.want === 'phrase')
        return span(list, i, dictated ? wordRun(list, last, true) : last);
      if (last - i >= 2) return span(list, i, last);
    }
    if (cue.want === 'key' && isOdd(t.text) && trim(t.text).length >= 6) return trimmed(t);
    if (cue.want === 'word' || cue.want === 'phrase') {
      if (isOdd(t.text)) return trimmed(t);
      const taken =
        isAbout(word) ||
        bare(list[i + 1]?.text ?? '') === 'than' ||
        word === '' ||
        cueOf(word) !== undefined ||
        !/^[\p{L}\d'’-]+\??$/u.test(trim(t.text));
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
        if (linked || spoken) return withoutAsking(list, last, span(list, i, last));
      }
      if (linked && taken) soft = true;
    }
    if (cue.want === 'number' && linked && isOdd(t.text) && hasDigit(t.text)) return trimmed(t);
    if (endsClause(t)) return undefined;
  }
  return undefined;
}

/** "The password is pelican?": the mark belongs to the sentence when the value is a word. */
const withoutAsking = (list: readonly Token[], last: number, value: Token): Token =>
  /^\p{L}+\?$/u.test(list[last]!.text) ? { ...value, end: value.end - 1 } : value;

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

const CARD = /^(?:cards?|debit|credit|visa|mastercard|amex|expires|exp|cvv|karte|tarjeta)$/;
const WIFI = /^(?:(?:wifi|wi-fi|wify|wlan)(?:-?\p{L}+)?|hotspot|network|ssid)$/u;
/**
 * What the words around the name of a secret make of it: "Wi-Fi password", "PIN for my debit card", "licence key".
 * They are read from `at` back to the start of the clause, and on to the value.
 */
function named(list: readonly Token[], at: number, value: number, cue: Cue): Pick<Found, 'kind' | 'field'> {
  const as = (kind: Kind, field: string): Pick<Found, 'kind' | 'field'> => ({ kind, field });
  const word = bare(list[at]!.text);
  let from = at;
  while (from > 0 && at - from < 14 && !endsClause(list[from - 1]!)) from--;
  const near = list.slice(from, value).map((t) => bare(t.text));
  const says = (name: RegExp): boolean => near.some((w) => name.test(w));
  const last = (name: RegExp): boolean => name.test(bare(list[at - 1]?.text ?? ''));
  if (cue.kind === 'login' || (cue.kind === 'key' && /^keys?$/.test(word))) {
    if (says(WIFI)) return as('wifi', 'password');
    if (cue.kind === 'key' && last(/^(?:licen[cs]e|product|serial|activation)$/)) return as('licence', 'key');
    if (cue.kind === 'key' && last(/^(?:recovery|backup)$/)) return as('recovery', 'codes');
  }
  if (cue.kind === 'code') {
    if (/^(?:pin|pincode)$/.test(word) && says(CARD)) return as('card', 'pin');
    if (/^codes?$/.test(word)) {
      const card = list.slice(Math.max(0, at - 25), at).some((t) => CARD.test(bare(t.text)));
      if (card && (last(/^(?:security|digit)$/) || near.includes('back'))) return as('card', 'code');
      if (last(/^sort$/)) return as('bank', 'routing');
      if (last(/^(?:backup|recovery)$/)) return as('recovery', 'codes');
      if (last(/^(?:company|corporate|corp|discount|membership)$/)) return as('membership', 'number');
      if (last(/^(?:licen[cs]e|activation)$/)) return as('licence', 'key');
    }
  }
  if (word === 'id' && last(/^(?:company|corporate|member|membership)$/)) return as('membership', 'number');
  if (cue.kind === 'bank' && says(/^(?:library|gym|club|member)$/)) return as('membership', 'number');
  return cue;
}

/** Between a name and its password: "and the password is", "/", "pw:". */
const isJoin = (t: Token): boolean =>
  /^(?:->|[/|:,=–—-]+)$/.test(t.text) ||
  /^(?:and|with|plus|the|my|key|is|are|its|it's)$/.test(bare(t.text)) ||
  isPasswordWord(bare(t.text));
/** After "login" or "Wi-Fi" stands a name, and this is the password that comes after it. */
function passwordOf(list: readonly Token[], name: number): Token | undefined {
  if (isUnmistakable(list[name]!.text)) return undefined;
  let i = name + 1;
  while (i < list.length && i <= name + 5 && isJoin(list[i]!)) i++;
  return i > name + 1 && isPairValue(list[i]?.text ?? '') ? trimmed(list[i]!) : undefined;
}

const WORDS_OF_DIGITS = String.raw`(?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|double|triple|[a-z])\b ?){3,20}`;
const NUMBER_WORD = String.raw`(?:number|numbers|no\.?|nr\.?|num|id|#|code)`;
const SAID = String.raw`(?:\s{0,2}(?::|=|#|-|–)\s{0,2}|\s{1,2}(?:is|are|it's|its)\s{1,2}|\s{1,2})`;
const MEMBER = new RegExp(
  String.raw`(?<![\p{L}\d])(?i:(?:member(?:ship)?|loyalty|frequent[ -]?fl[yi]er|rewards?|bonus|miles|clubcard)(?:\s(?:card|account))?(?<n>\s{0,2}${NUMBER_WORD})?|(?<c>(?:company|corporate|discount|employee discount|corp)\s(?:code|id|rate code)))(?:\s(?:for|at|with|of)(?:\s[\p{L}\d&.'’-]{1,20}){1,3}?)?(?i:${SAID}(?:number\s|code\s|is\s)?)(?<v>[A-Z]{0,4}[ -]?\d(?:[\dA-Z]|[ -](?=\d)){2,24}|[A-Z][A-Z\d]{0,11}(?:-[A-Z\d]{1,12}){0,3}|${WORDS_OF_DIGITS})(?![\p{L}\d])`,
  'gu',
);
/** The numbers and codes of a company or a programme (R-377). */
function memberships(text: string): Found[] {
  const found: Found[] = [];
  for (const m of text.matchAll(MEMBER)) {
    const { n, c, v = '' } = m.groups ?? {};
    const value = v.trimEnd();
    const digits = value.replace(/\D/g, '').length;
    const spoken = /^[a-z ]+$/.test(value);
    if (spoken && value.split(' ').filter((w) => NUMBER_WORDS.has(w)).length < 3) continue;
    // "Member since 2019", "a member of 24 clubs": without the word for a number it takes a long one.
    if (!spoken && c === undefined && digits < (n === undefined ? 6 : 3)) continue;
    // A code of letters alone is written large.
    if (!spoken && c !== undefined && digits === 0 && !/^[A-Z][A-Z-]{3,}$/.test(value)) continue;
    const start = m.index + m[0].lastIndexOf(v);
    found.push({ start, end: start + value.length, kind: 'membership', field: 'number', by: 'word' });
  }
  return found;
}

const MI_CLAVE: Cue = { kind: 'login', field: 'password', want: 'word' };
/** "Mi clave" is a password. "La clave" is a code, or the key to something else. */
const cueAt = (list: readonly Token[], i: number): Cue | undefined =>
  bare(list[i]!.text) === 'clave' && /^(?:mi|nuestra)$/.test(bare(list[i - 1]?.text ?? ''))
    ? MI_CLAVE
    : cueOf(bare(list[i]!.text));

/** A word that names a secret, and the value after it (R-312, step 2). */
export function words(text: string, list: readonly Token[]): Found[] {
  const found: Found[] = memberships(text);
  const dictated = isDictated(text);
  /** Two words can name one value. The one nearer to it is right: "Apple ID password", "login is customer number". */
  const add = (value: Token, kind: Kind, field: string): void => {
    const { start, end } = field === 'code' ? onlyNumber(text, value) : value;
    const there = found.find((f) => f.start === start && f.end === end);
    if (there === undefined) found.push({ start, end, kind, field, by: 'word' });
    else if (!(there.kind === 'wifi' && kind === 'login')) Object.assign(there, { kind, field });
  };
  let other = -Infinity;
  for (const [i] of list.entries()) {
    const cue = cueAt(list, i);
    if (cue === undefined) continue;
    if (OTHER_AFTER.has(bare(list[i + 1]?.text ?? '')) || OTHER_BEFORE.has(bare(list[i - 1]?.text ?? ''))) {
      other = i;
      continue;
    }
    // "The error code on the alarm is 4471."
    if (cue.place === true && i - other <= 4 && !list.slice(other, i).some(endsMark)) continue;
    const question = asks(list, i);
    const value = valueAfter(list, i, cue, dictated);
    if (question && value !== undefined && !givenInQuestion(list, value, cue, text)) continue;
    if (value !== undefined) {
      const at = list.findIndex((x) => x.start <= value.start && value.start < x.end);
      const { kind, field } = named(list, i, at, cue);
      const password = cue.want === 'key' && field === 'password' ? passwordOf(list, at) : undefined;
      if (password === undefined) add(value, kind, field);
      else {
        add(value, kind, kind === 'wifi' ? 'network' : 'user');
        add(password, kind, field);
      }
      if (cue.kind === 'code') for (const other of others(list, at, value)) add(other, kind, field);
    }
    // "use X as the password", "X, that's the password": the value stands before its word.
    else if (cue.want === 'word') {
      const at = list.slice(0, i).findLastIndex((b, k) => k >= i - 6 && isStrong(b.text));
      const { kind, field } = named(list, i, i + 1, cue);
      const said = at >= 0 ? strongPart(list[at]!) : isMyPassword(list, i, isAbout);
      if (said !== undefined) add(said, kind, field);
    }
  }
  for (const f of before(text, list))
    if (!found.some((o) => o.start < f.end && f.start < o.end)) found.push(f);
  // A list of codes: every further one of the same form belongs to it.
  if (/\b(?:backup|recovery|2fa|two[- ]factor) codes?\b/i.test(text)) {
    for (const m of text.matchAll(
      /(?<![\w-])(?:\d{4} \d{4}|\d{6,10}|[a-z0-9]{4,5}-[a-z0-9]{4,5})(?![\w-])/g,
    )) {
      found.push({
        start: m.index,
        end: m.index + m[0].length,
        kind: 'recovery',
        field: 'codes',
        by: 'word',
      });
    }
  }
  return found;
}

/** The value in `NAME=value`, or the whole when it has no name before it. */
function strongPart(t: Token): Token {
  const whole = trimmed(t);
  const name = /^[A-Za-z][\w-]{1,60}[=:](?=[^=])/.exec(whole.text)?.[0].length ?? 0;
  const value = { ...whole, text: whole.text.slice(name), start: whole.start + name };
  return name > 0 && isStrong(value.text) ? value : whole;
}

/** A value that nothing but its form gives away. */
function unnamed(t: Token): Found {
  const { start, end } = strongPart(t);
  const key = /(?:key|token|secret)["']?[=:]$/i.test(t.text.slice(0, start - t.start));
  return {
    start,
    end,
    ...(key ? { kind: 'key', field: 'key' } : { kind: 'login', field: 'password' }),
    by: 'pair',
  };
}

/** A login as people write it, with nothing that names it (R-312, step 3). */
export function pairs(list: readonly Token[]): Found[] {
  const found: Found[] = [];
  const take = (t: Token): void => {
    found.push(unnamed(t));
  };
  for (const [i, t] of list.entries()) {
    const next = list[i + 1];
    if (isUnmistakable(t.text)) take(t);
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

/** A name that a login can have, as far as its form goes. */
const isName = (s: string): boolean =>
  /^[\p{L}\d._@+-]{2,64}$/u.test(s) &&
  !ABOUT_A_VALUE.has(s.toLowerCase()) &&
  cueOf(bare(s)) === undefined &&
  !isUnmistakable(s);

/** The user name or the network that stands before a password: plain, and one thing with it. */
export function names(list: readonly Token[], found: readonly Found[]): Found[] {
  const out = found.map((f) => ({ ...f }));
  for (const f of found) {
    if (f.field !== 'password') continue;
    const at = list.findIndex((t) => t.start <= f.start && f.start < t.end);
    let k = at - 1;
    while (k >= 0 && k > at - 7 && isJoin(list[k]!)) k--;
    const t = list[k];
    if (t === undefined || endsClause(t)) continue;
    const { text, start, end } = trimmed(t);
    const there = out.find((o) => o.start < end && start < o.end);
    if (there !== undefined) {
      // "wifi: BlueHeron / ...": what the name belongs to, its password does too.
      const mine = out.find((o) => o.start === f.start);
      if (mine !== undefined && (there.field === 'user' || there.field === 'network')) mine.kind = there.kind;
      continue;
    }
    const lead = bare(list[k - 1]?.text ?? '');
    const parted = list.slice(k + 1, at).some((j) => /^[/|]$/.test(j.text));
    const said =
      /^(?:user|username|login|loggin|as|id|name|network|ssid|called)$/.test(lead) ||
      (/^(?:is|it's|its)$/.test(lead) && !isPlain(text));
    const formed = /^[\p{L}\d]+[._][\p{L}\d._]+$/u.test(text);
    if (!isAddress(text) && !(isName(text) && (parted || formed || (said && k < at - 1)))) continue;
    out.push({ start, end, kind: f.kind, field: f.kind === 'wifi' ? 'network' : 'user', by: f.by });
  }
  return out;
}

/** Where one secret stands, another value that was made to be a secret is one too. */
export function company(list: readonly Token[], found: readonly Found[]): Found[] {
  if (found.length === 0) return [];
  return list
    .filter((t) => isStrong(t.text) && !found.some((f) => f.start < t.end && t.start < f.end))
    .map(unnamed);
}
