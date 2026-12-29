import { ABOUT_A_VALUE } from '../redact/patterns.ts';
import {
  type Cue,
  BEFORE_A_YEAR,
  BY_MEANS_OF,
  HAS_A_PIN,
  LINK,
  OTHER_AFTER,
  OTHER_BEFORE,
  OTHER_BETWEEN,
  PURPOSE,
  SAID_OF_IT,
  STILL,
  cueOf,
  isPasswordWord,
  isTopic,
} from './cues.ts';
import { beforeJob, beginning, beginsOrder, isBeginning, thatWorks } from './doubt.ts';
import type { Found, Kind } from './kinds.ts';
import {
  COSTS,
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
import { clauseRun } from './runs.ts';
import {
  type Token,
  NUMBER_WORDS,
  SPOKEN_SIGNS,
  bare,
  endsAt,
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
  isWrittenAsName,
  isUnmistakable,
  onlyNumber,
  span,
  trim,
  trimmed,
  wordSet,
} from './text.ts';

/** Words that say something of a password and are none. */
const isAbout = (word: string): boolean =>
  ABOUT_A_VALUE.has(word) || SAID_OF_IT.has(word) || JUDGED.has(word);
const JUDGED = wordSet(
  'hard easy difficult tricky simple obvious impossible annoyingly case schwer einfach schwierig leicht difícil fácil',
  'difficile facile moeilijk makkelijk',
);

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

/** So many words stand between the name of a secret and its value, and so many when they say what it is for. */
const [MOST_BETWEEN, MOST_WITH_PURPOSE] = [9, 20];
/** "From the 1948 games". "Changed from 1998 to 2004" gives two codes. */
const isYear = (list: readonly Token[], i: number): boolean =>
  /^(?:1[89]|20)\d\d\W*$/.test(list[i]!.text) &&
  BEFORE_A_YEAR.has(bare(list[i - 1]?.text ?? '')) &&
  !isNumber(list[i + 2]?.text ?? '');

/** Reads the value that follows the word at `at`. */
function valueAfter(list: readonly Token[], at: number, cue: Cue, dictated: boolean): Token | undefined {
  const [name, next] = [list[at]!, list[at + 1]];
  const short = /['’]s$/.test(name.text) && !/^[ld]['’]/i.test(name.text);
  // "The alarm's 9034", "the password's quokka": not "the password's strength is low".
  const alone = next !== undefined && (endsClause(next) || at + 2 === list.length);
  const figures = next !== undefined && (isNumber(next.text) || NUMBER_WORDS.has(bare(next.text)));
  let linked = short && (cue.want === 'number' ? figures : alone);
  /** After "is the", "is wrong": only something that is no word of a sentence can still be the value. */
  let isEmphasis =
    !/^(?:senha|palavra)/.test(bare(name.text)) &&
    /^(?:a|an|ein|eine|una?|une|um|uma|een)$/.test(bare(list[at - 1]?.text ?? ''));
  let soft = isEmphasis;
  const hasPurpose = cue.want === 'number' && cue.place !== true && PURPOSE.test(bare(next?.text ?? ''));
  const most = hasPurpose ? MOST_WITH_PURPOSE : MOST_BETWEEN;
  for (let i = at + 1; i < list.length && i <= at + most; i++) {
    const t = list[i]!;
    const word = bare(t.text);
    if (/[:=]$/.test(list[i - 1]!.text)) [linked, soft] = [true, false];
    // "The password pomegranate and off you go, two adults to Porto": what follows the comma is of something else.
    const isPast = !linked && list.slice(at + 2, i).some((x) => /[,;]$/.test(x.text));
    // "… will ask for a password, it is Juniper", "… hasn't changed, still barnacle".
    if (
      /,$/.test(list[i - 1]!.text) &&
      /^(?:it|it's|it’s|its|still|now|es|c'est|c’est|è|é|sie|jetzt|noch|sigue)$/.test(word)
    ) {
      // "…, now get me to Leeds"
      if (beginsOrder(list, i + 1)) return undefined;
      [linked, soft, isEmphasis] = [true, false, false];
      continue;
    }
    if ((cue.want === 'word' || cue.want === 'phrase') && (linked || i === at + 1)) {
      const last = quotedRun(list, i);
      if (last > i && !list.slice(i, last + 1).some((x) => IS_RULE.test(bare(x.text))))
        return span(list, i, last);
    }
    // After a colon stands the value, whatever its words are.
    if (cue.want === 'word' && /:$/.test(list[i - 1]!.text) && !SAYS_MORE.has(word) && !hasDigit(t.text)) {
      const last = wholeRun(list, i);
      if (last - i >= 2 && !list.slice(i, last + 1).some((x) => IS_RULE.test(bare(x.text))))
        return span(list, i, last);
    }
    if (i === at + 1 && isToSomebody(list, at)) {
      const to = list[i + 1];
      const isValue = to !== undefined && isOdd(to.text) && !isAddress(to.text) && !isWrittenAsName(to.text);
      return isValue ? trimmed(to) : undefined;
    }
    // "Ya no sirve", "is not the one": what is denied is no value, except when it can be nothing else.
    if (isDenial(list, i) || SAYS_MORE.has(word)) {
      if (cue.want !== 'number') soft = true;
      continue;
    }
    if (linked && JUST.test(word) && i + 1 < list.length) continue;
    if (isPast && /^(?:to|with|now|no)$/.test(word)) continue;
    if (LINK.test(t.text.toLowerCase()) || LINK.test(word)) {
      linked = true;
      // "The password to the laptop is": what stood before the "is" says which one.
      if (IS.test(word) || IS.test(t.text)) soft = isEmphasis;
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
      if (BY_MEANS_OF.test(word) || (word === 'on' && cue.linked === true && isCodeAfterOn(list, i))) {
        linked = true;
        continue;
      }
      const isOther = OTHER_BETWEEN.has(word) && !(hasPurpose && HAS_A_PIN.has(word));
      if (isOther || isClockOrSize(t.text) || (hasPurpose && COSTS.test(word))) return undefined;
      // So far from the name only an "is" leads on to its value.
      if (i > at + MOST_BETWEEN && !linked) continue;
      if (isYear(list, i)) continue;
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
    if (
      startsSpoken &&
      cue.want !== 'key' &&
      !soft &&
      !(isPast && (cue.want === 'word' || cue.want === 'phrase')) &&
      (last > i || NUMBER_WORDS.has(word))
    ) {
      if (cue.want === 'word' || cue.want === 'phrase')
        return span(list, linked ? i : beginning(list, at, i), clauseRun(list, last));
      if (last - i >= 2) return span(list, i, last);
    }
    if (cue.want === 'word' && ((linked && !soft) || i === at + 1) && /^\d{1,4}$/.test(trim(t.text))) {
      const last = figureRun(list, i);
      const figures = list
        .slice(i, last + 1)
        .map((x) => x.text)
        .join('')
        .replace(/\D/g, '');
      return figures.length >= 3 && !isMeasure(list, i, last) ? span(list, i, last) : undefined;
    }
    if (
      cue.want === 'key' &&
      (linked || i === at + 1) &&
      /^\p{Ll}{3,}(?:-\p{Ll}{2,})+-?\d+$/u.test(trim(t.text))
    )
      return trimmed(t);
    const isMade = isOdd(t.text) && (!isWrittenAsName(t.text) || isSaidToBe(list, at, i));
    if (cue.want === 'key' && isMade && trim(t.text).length >= 6) return trimmed(t);
    if (cue.want === 'word' || cue.want === 'phrase') {
      const linkAhead = list
        .slice(i + 1, i + 7)
        .some((x) => LINK.test(bare(x.text)) && !/^(?:to|with|no)$/.test(bare(x.text)));
      // "Das Passwort vom Gäste-WLAN lautet": what stands before the "is" is the name.
      const isName = !linked && i > at + 1 && linkAhead && !isStrong(t.text);
      if (isMade && !isName) return trimmed(t);
      // "The password is please wipe your feet."
      const isPhrase = word === 'please' && clauseRun(list, i) - i >= 2;
      const taken =
        (isAbout(word) && !isPhrase) ||
        bare(list[i + 1]?.text ?? '') === 'than' ||
        word === '' ||
        cueOf(word) !== undefined ||
        !/^[\p{L}\d'’-]+\??$/u.test(trim(t.text));
      if (cue.want === 'phrase' && linked && !soft && word !== 'from') {
        const last = clauseRun(list, i);
        if (last - i >= 2) return span(list, i, last);
      }
      if (!soft && !taken && (linked || (dictated && !linkAhead))) {
        const last = clauseRun(list, i);
        // Spoken without "is": only a run that holds a number or the name of a sign is a value.
        const spoken = list
          .slice(i, last + 1)
          .some((x) => NUMBER_WORDS.has(bare(x.text)) || SPOKEN_SIGNS.has(bare(x.text)));
        const from = linked ? i : beginning(list, at, i);
        // "The phrase of the day was funny": the words of a wallet are more than one.
        const isLone = cue.kind === 'recovery' && last === i;
        if ((linked && !isLone) || spoken) return withoutAsking(list, last, span(list, from, last));
      }
      if (!linked && i === at + 1 && (!taken || isBeginning(word)) && !OTHER_AFTER.has(word)) {
        const last = beforeJob(list, at) ?? thatWorks(list, at);
        if (last !== undefined && list.slice(i, last + 1).every((x) => cueOf(bare(x.text)) === undefined))
          return span(list, i, last);
      }
      if (linked && taken) soft = true;
    }
    if (cue.want === 'number' && linked && isOdd(t.text) && hasDigit(t.text)) return trimmed(t);
    // "Digicode 47B12"
    if (
      cue.want === 'number' &&
      i === at + 1 &&
      /^(?=(?:\D*\d){2})\d*[A-Z]{1,2}\d*[A-Z]?$/.test(trim(t.text)) &&
      trim(t.text).length >= 4
    )
      return trimmed(t);
    if (cue.want === 'number' && linked && cue.place !== true && isCodeWord(t, bare(name.text)))
      return trimmed(t);
    if (endsAt(list, i)) return undefined;
  }
  return undefined;
}

/**
 * "The wifi is MarbleFox", "password MarbleFox": what is written as the names of companies are is a value only right there,
 * and in "the wifi at McKinsey is down" it is none.
 */
const isSaidToBe = (list: readonly Token[], at: number, i: number): boolean => {
  const before = list[i - 1]!;
  if (/[:=]$/.test(before.text) || /^[-–—]$|^->$/.test(before.text)) return true;
  if (i > at + 1) return IS.test(bare(before.text)) || /^(?:was|now|still)$/.test(bare(before.text));
  const isOver = i === list.length - 1 || endsMark(list[i]!);
  return isOver && isPasswordWord(bare(list[at]!.text)) && !endsMark(list[at]!);
};

/** "Send the wifi password to Kim", "never share my password with anyone": who gets it, and not what it is. */
const isToSomebody = (list: readonly Token[], at: number): boolean =>
  /^(?:to|with)$/.test(bare(list[at + 1]?.text ?? '')) &&
  list
    .slice(Math.max(0, at - 8), at)
    .some((t, k, near) => HANDS.test(bare(t.text)) && !near.slice(k).some(endsClause));
const HANDS =
  /^(?:sen[dt]s?|sending|texts?|texted|texting|gives?|gave|given|giving|shar(?:e|es|ed|ing)|tells?|told|telling|forward(?:s|ed|ing)?|e?-?mail(?:s|ed|ing)?|messaged?|reads?|reading|shows?|showed|showing|hands?|handed|pass|passed|post(?:s|ed)?|whatsapp(?:ed)?|leaks?|leaked|reveal(?:ed)?|sold|sell)$/;

/** "The password is pelican?": the mark belongs to the sentence when the value is a word. */
const withoutAsking = (list: readonly Token[], last: number, value: Token): Token =>
  /^\p{L}+\?$/u.test(list[last]!.text) ? { ...value, end: value.end - 1 } : value;

/** How far a spoken value runs: number words, the names of signs and single letters. */
function spokenRun(list: readonly Token[], from: number): number {
  let last = from;
  while (last + 1 < list.length && isSpoken(bare(list[last + 1]!.text)) && !endsClause(list[last]!)) last++;
  return last;
}
/** "4 4 7 1", "55 82 13". */
function figureRun(list: readonly Token[], from: number): number {
  let last = from;
  while (/^\d{1,4}[.,;!?]*$/.test(list[last + 1]?.text ?? '') && !endsMark(list[last]!)) last++;
  return last;
}
/** A code that is a word: "el código es perro-verde" after "clave", "the door code is HERON". */
const isCodeWord = (t: Token, name: string): boolean =>
  (/^(?:clave|passcode)$/.test(name) && /^\p{L}{3,}(?:-\p{L}{3,})+$/u.test(trim(t.text))) ||
  (/^\p{Lu}{4,}$/u.test(trim(t.text)) && !isAbout(bare(t.text)));

const IS = /^(?:is|are|ist|es|est|è|é|lautet|=)$/;
const IS_RULE =
  /^(?:characters?|letters?|digits?|symbols?|zeichen|caracteres|caractères|caratteri|required|minimum|optional)$/;
/** `password "open the door and run"`: somebody who sets marks around it says where it ends. */
const MOST_QUOTED = 12;
/** `password "is too short"` */
const SAYS_WRONG = /^(?:is|was|must|has|have|does|should|cannot|can|not|too|incorrect|ist|muss|war|es|debe)$/;
function quotedRun(list: readonly Token[], from: number): number {
  const first = list[from]!.text;
  if (!/^["“„«][\p{L}\d]/u.test(first) || /["”“»]\W*$/.test(first) || SAYS_WRONG.test(bare(first)))
    return from;
  const last = list.findIndex((t, i) => i > from && i <= from + MOST_QUOTED && /["”“»]\W*$/.test(t.text));
  return last < 0 ? from : last;
}
/** To the end of the clause, small words included. */
function wholeRun(list: readonly Token[], from: number): number {
  let last = from;
  while (
    last + 1 < list.length &&
    last - from < 14 &&
    !endsMark(list[last]!) &&
    /^\p{L}[\p{L}\d'’-]*[.,;!?]*$/u.test(list[last + 1]!.text)
  )
    last++;
  return last;
}

/** "Opens on 2468", not "opens on 2027". */
const isCodeAfterOn = (list: readonly Token[], i: number): boolean =>
  isNumber(list[i + 1]?.text ?? '') &&
  !/^(?:19|20)\d\d\W*$/.test(list[i + 1]!.text) &&
  trim(list[i + 1]!.text).length >= 4;
/** "No" is a number only before one: "clave no 4471", and not "ya no sirve". */
const isDenial = (list: readonly Token[], i: number): boolean => {
  const word = bare(list[i]!.text);
  if (word === 'no') return !hasDigit(list[i + 1]?.text ?? '');
  return /^(?:not|nicht|ne|non|não|niet|geht)$|n['’]t$|^(?:has|have|does|is|did|do|wo|ca)nt$/.test(word);
};
/** What a sentence tells of a password in the place of the password. */
const SAYS_MORE = wordSet(
  'must has have had needs need can cannot may might does did do says said expires expired runs ran requires required contains',
  'went got gets came comes stopped keeps fails failed muss hat wurde kann soll funktioniert läuft gilt tiene debe caduca ha',
  'a doit expire peut deve scade può precisa expira moet werkt',
);
const JUST = /^(?:just|simply|literally|einfach|simplement|semplicemente|simplemente|gewoon)$/;

const CARD =
  /^(?:cards?|\p{L}*karten?(?:-pin)?|kreditkarte\p{L}*|carte|carta|debit|credit|visa|mastercard|amex|expires|exp|cvv|tarjeta)$/u;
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
    if (/(?:^|-)(?:pin|pincode)$/.test(word) && says(CARD)) return as('card', 'pin');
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
  const value = list[i];
  if (value === undefined || !isPairValue(value.text)) return undefined;
  // "wifi BlueHeron trout-lake-77": with nothing between the two, only what is made to be a secret.
  return i > name + 1 || isStrong(value.text) || /^\p{L}+(?:-\p{L}+)*-\d+$/u.test(trim(value.text))
    ? trimmed(value)
    : undefined;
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

const A_PASSWORD: Cue = { kind: 'login', field: 'password', want: 'word' };
const OF_A_LOGIN =
  /^(?:wi-?fi|wlan|netflix|spotify|correo|email|e-mail|mail|cuenta|banco|móvil|ordenador|portátil|tablet|ipad|iphone|laptop|computer|ordinateur|téléphone|compte|account|konto|router|app|portal)$/;
/** "La clave del wifi es girasol", "le code wifi est tournesol": the word for a code, and a password by what it opens. */
function isCodeOfLogin(list: readonly Token[], i: number): boolean {
  if (!/^(?:clave|codes?|código|codice|schlüssel|clé|chiave|chave|sleutel)$/.test(bare(list[i]!.text)))
    return false;
  if (OF_A_LOGIN.test(bare(list[i - 1]?.text ?? ''))) return !hasDigitAfter(list, i);
  for (let k = i + 1; k < list.length && k <= i + 6 && !endsMark(list[k]!); k++) {
    if (IS.test(bare(list[k]!.text))) return false;
    if (OF_A_LOGIN.test(bare(list[k]!.text))) return !hasDigitAfter(list, k);
  }
  return false;
}
const hasDigitAfter = (list: readonly Token[], i: number): boolean =>
  list.slice(i + 1, i + 6).some((t) => hasDigit(t.text));
/** "Mi clave" is a password. "La clave" is a code, or the key to something else. */
const cueAt = (list: readonly Token[], i: number): Cue | undefined =>
  bare(list[i]!.text) === 'question' && !/^(?:security|secret)$/.test(bare(list[i - 1]?.text ?? ''))
    ? undefined
    : (bare(list[i]!.text) === 'clave' && /^(?:mi|nuestra)$/.test(bare(list[i - 1]?.text ?? ''))) ||
        isCodeOfLogin(list, i)
      ? A_PASSWORD
      : cueOf(
          bare(list[i]!.text) === 'box' && /^(?:key|lock)$/.test(bare(list[i - 1]?.text ?? ''))
            ? 'lockbox'
            : bare(list[i]!.text),
        );

/** "The building code is 2018": the year of a rule. */
const isLaw = (list: readonly Token[], i: number, value: string): boolean =>
  /^(?:(?:bau)?codes?|código|codice)$/.test(bare(list[i]!.text)) &&
  /^(?:19|20)\d\d$/.test(value) &&
  (/^(?:building|zoning|fire|electrical|plumbing|penal|civil|tax|labou?r|housing|safety)$/.test(
    bare(list[i - 1]?.text ?? ''),
  ) ||
    /^(?:from|of|since|de|del|di|von|seit)$/.test(bare(list[i + 1]?.text ?? '')));

/** "Check engine, code P0301", "the dishwasher shows code 4471": what a machine says of itself. */
const saysOne = (near: readonly Token[], form: RegExp): boolean => near.some((t) => form.test(bare(t.text)));
const TRIP = /^(?:hotel|flight|airline|booking|reservation|restaurant|airbnb|hostel|trip|car|table)$/;
function isOfAMachine(list: readonly Token[], i: number): boolean {
  if (!/^(?:codes?|código|codice)$/.test(bare(list[i]!.text))) return false;
  const [lead, after] = [list.slice(Math.max(0, i - 4), i), list.slice(i + 1, i + 9)];
  // "The confirmation code for the hotel": of a booking, and none that a sender made for a sign-in.
  if (/^(?:confirmation|booking|reservation)$/.test(bare(lead.at(-1)?.text ?? '')))
    return saysOne([...lead, ...after], TRIP);
  if (
    /^(?:shows?|showing|displays?|displaying|flashes|flashing|throws|throwing|threw|zeigt|muestra|affiche|mostra|toont)$/.test(
      bare(lead.at(-1)?.text ?? ''),
    ) ||
    /^(?:engine|fault|trouble|diagnostic|obd2?|motor|moteur|motore)$/.test(bare(lead.at(-1)?.text ?? ''))
  )
    return true;
  return (
    after.some((t) => /^[PBCU][0-3][\dA-F]{3}[.,;!?]*$/.test(t.text)) &&
    saysOne(
      [...lead, ...after],
      /^(?:engine|motor|car|van|truck|auto|coche|voiture|obd2?|mechanic|garage|check|dashboard|light)$/,
    )
  );
}
/** "The number on the key safe is 209": what is painted there, and not what opens it. */
const isOnTheBox = (list: readonly Token[], i: number): boolean =>
  /^(?:safe|box|lockbox|keybox|keysafe|schlüssel(?:safe|box|kasten|tresor))$/.test(bare(list[i]!.text)) &&
  /(?:number|nummer|número|numéro|numero|sticker|label) (?:\p{L}+ )?(?:on|auf|en|sur|su|op)(?: \p{L}+){0,3}$/u.test(
    list
      .slice(Math.max(0, i - 6), i)
      .map((t) => bare(t.text))
      .join(' '),
  );

/** "WHERE id = 48213": the number of a row. */
const isInProgram = (list: readonly Token[], i: number): boolean =>
  bare(list[i]!.text) === 'id' &&
  (/^(?:where|and|or|on|set|by|select|\{|\()$/i.test(list[i - 1]?.text ?? '') ||
    /^(?:=|==|===|in)$/i.test(list[i + 1]?.text ?? ''));
/** "Connect pin 4821 of the board", "solder pin 1204 to ground": the number of a contact. */
function isOfABoard(list: readonly Token[], i: number): boolean {
  if (!/^pins?$/.test(bare(list[i]!.text)) || !isShortNumber(list[i + 1]?.text ?? '')) return false;
  const [lead, after] = [list.slice(Math.max(0, i - 3), i), list.slice(i + 2, i + 8)];
  return (
    lead.some((t) => WIRES.test(bare(t.text))) || [...lead, ...after].some((t) => BOARD.test(bare(t.text)))
  );
}
const WIRES =
  /^(?:connect(?:s|ed)?|solder(?:ed)?|wire[ds]?|bridge|jumper|ground|short|pull|probe|measure|verbinde|löte|messe|conecta|suelda|connecte|soude|collega|salda|ligue|verbind)$/;
const BOARD =
  /^(?:board|breadboard|arduino|raspberry|gpio|chip|connector|header|ground|gnd|led|relay|sensor|circuit|socket|microcontroller|esp32|resistor|volt(?:s|age)?|pinout|platine|stecker|masse|placa|conector|carte|broche|scheda|connettore|printplaat)$/;
/** "Our pin badge order is 5000 pieces", "the lapel pins cost 1200": a pin that one can hold. */
function isOfMetal(list: readonly Token[], i: number): boolean {
  if (!/^pins?$/.test(bare(list[i]!.text))) return false;
  return PIN_OF.test(bare(list[i - 1]?.text ?? '')) || PIN_THING.test(bare(list[i + 1]?.text ?? ''));
}
const PIN_OF =
  /^(?:lapel|enamel|bowling|safety|hair|bobby|drawing|rolling|push|tent|hinge|firing|cotter|tie|shear|locking|souvenir|metal|steel|brass|clevis|dowel)$/;
const PIN_THING =
  /^(?:badges?|boards?|orders?|cushions?|stripes?|wheels?|balls?|collections?|makers?|holes?|headers?|connectors?|packs?|trading|designs?|supplier)$/;
/** "Code 4471 is an error", "code 4471 means low ink": the number is the name of what happened. */
const isReference = (list: readonly Token[], i: number): boolean => {
  if (!/^(?:codes?|código|codice)$/.test(bare(list[i]!.text)) || !isNumber(list[i + 1]?.text ?? ''))
    return false;
  const [verb, then] = [bare(list[i + 2]?.text ?? ''), bare(list[i + 3]?.text ?? '')];
  if (endsMark(list[i + 1]!)) return false;
  if (
    /^(?:not|means?|meant|keeps?|shows?|appears?|says|came|comes|pops?|bedeutet|heißt|erscheint|significa|aparece|sale|signifie|apparaît|betekent)$/.test(
      verb,
    )
  )
    return true;
  return (
    /^(?:is|was|ist|war|es|est|è|é)$/.test(verb) &&
    /^(?:an?|not|only|ein|eine|una?|une|kein|the|der|la|el)$/.test(then) &&
    ERROR.test(
      list
        .slice(i + 3, i + 9)
        .map((t) => bare(t.text))
        .join(' '),
    )
  );
};
const ERROR =
  /(?<!\p{L})(?:errors?|warnings?|faults?|failures?|problems?|jams?|message|fehler\p{L}*|störung|warnung|avería|fallo|aviso|erreur|panne|errore|guasto|erro|fout|storing)(?!\p{L})/u;
const isTooShort = (name: string, text: string, value: Token): boolean =>
  !/^(?:ssn|social)$/.test(name) && text.slice(value.start, value.end).replace(/[^\p{L}\d]/gu, '').length < 6;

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
    if (isOfAMachine(list, i) || isOnTheBox(list, i)) continue;
    if (isInProgram(list, i) || isReference(list, i) || isOfABoard(list, i) || isOfMetal(list, i)) continue;
    const question = asks(list, i);
    const value = valueAfter(list, i, cue, dictated);
    // "Car insurance went up to 1320": a paper has a longer number than a year or a price.
    // "The security question was silly."
    if (
      value !== undefined &&
      cue.field === 'text' &&
      /(?<!\p{L})was \p{Ll}+$/u.test(text.slice(list[i]!.start, value.end))
    )
      continue;
    if (
      value !== undefined &&
      isPasswordWord(bare(list[i]!.text)) &&
      !endsMark(list[i]!) &&
      isTopic(bare(list[i + 1]?.text ?? ''), bare(list[i + 2]?.text ?? '')) &&
      !isStrong(text.slice(value.start, value.end))
    )
      continue;
    if (value !== undefined && isLaw(list, i, text.slice(value.start, value.end))) continue;
    if (value !== undefined && cue.kind === 'identity' && isTooShort(bare(list[i]!.text), text, value))
      continue;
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

/**
 * A login as people write it, with nothing that names it (R-312, step 3). A document writes "X / Y" of anything, so
 * there only an address before it, or its own form, makes a value of it.
 */
export function pairs(list: readonly Token[], isMarked = false): Found[] {
  const found: Found[] = [];
  const take = (t: Token): void => {
    found.push(unnamed(t));
  };
  for (const [i, t] of list.entries()) {
    const next = list[i + 1];
    if (isUnmistakable(t.text) && !(isMarked && isCode(t.text))) take(t);
    if (next === undefined) continue;
    // `name / value`, and `name : value` after an address.
    const isPair = isMarked
      ? isAddress(list[i - 1]?.text ?? '') && isStrong(next.text)
      : isPairValue(next.text);
    if (/^[/|]$/.test(t.text) && i > 0 && isPair) take(next);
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

/** "SystemMaxUse=2G", "scale(1→1.15)", "%2e%2e%2f": the signs of a program. */
const isCode = (s: string): boolean => /[/\\→×–=|]|%[\da-f]{2}|&\w+;|\?\W?$/i.test(s);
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
export function company(list: readonly Token[], found: readonly Found[], isMarked = false): Found[] {
  if (found.length === 0) return [];
  return list
    .filter(
      (t) =>
        isStrong(t.text) &&
        !(isMarked && isCode(t.text)) &&
        !found.some((f) => f.start < t.end && t.start < f.end),
    )
    .map(unnamed);
}
