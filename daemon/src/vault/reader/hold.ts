import { ABOUT_A_VALUE } from '../../redact/patterns.ts';
import {
  BEFORE_A_TIME,
  LINK,
  OTHER_AFTER,
  OTHER_BEFORE,
  SAID_OF_IT,
  STILL,
  UNIT,
  cueOf,
  isPasswordWord,
} from '../cues.ts';
import { goesOn } from '../doubt.ts';
import { OF_A_PRICE, isClockOrSize, isTimeLike } from '../locks.ts';
import { opensNothing } from '../opens-nothing.ts';
import { isOrdinary, isOtherFigure, isPlainThing } from '../ordinary.ts';
import { hasPhoneForm, isPhone } from '../phone.ts';
import { isNumberOfAThing } from '../reference.ts';
import { givenForSite, isWhereToSignIn } from '../site.ts';
import { NAMES_A_SERVICE, ONE_BY_ONE, isInWords, isNamed, isValueLike } from '../suspect.ts';
import { type Token, bare, endsClause, hasDigit, isAddress, isWrittenAsName, span, tokens } from '../text.ts';
import { mayBeOfAList } from '../word-list.ts';

/*
 * What is held back from the cloud model while nobody has read the message: only a part with a clear sign of a secret.
 * Everything else goes on as it was written, a doubtful part as well, so that a reader that is slow or fails is in nobody's
 * way. What the reader then finds is taken out later, and what it finds to be none comes back into the message.
 */

interface Place {
  start: number;
  end: number;
}

/** What stays back while nobody has read it, and what the reader is asked about place by place. */
type How = 'hold' | 'ask';

interface About {
  isKnown?: boolean;
  follows?: boolean;
}

const STANDS_FOR_ANOTHER = /\[(?:vault|removed): [^\][\n]{0,400}\]/g;
/** So many words behind the name of a secret wait. */
const MOST_WORDS = 6;
const MOST_HELD = 50;

/** A number that says itself that it is none: a price, a measure, a date, a telephone number, the number of an order. */
function isOpen(text: string, list: readonly Token[], i: number, how: How): boolean {
  const t = list[i]!;
  const next = bare(list[i + 1]?.text ?? '');
  const said = t.text.replace(/[.,;:!?)]+$/, '');
  return (
    isAddress(t.text) ||
    hasPhoneForm(said) ||
    isOtherFigure(said) ||
    isClockOrSize(said) ||
    isPhone(text, list, t) ||
    /^[~<>]?[$€£]/.test(t.text) ||
    (hasDigit(t.text) && UNIT.test(next) && !/[,;)]$/.test(t.text)) ||
    (/^\d{1,3}$/.test(said) && OF_A_VALUE.test(next)) ||
    (how !== 'ask' && ((/\p{L}/u.test(said) && isPlainThing(said)) || isTimeOrPrice(list, i))) ||
    isPriceOrTown(said, list, i) ||
    isYear(said, list[i - 1]) ||
    // Without the comma behind it, which is no part of the number.
    (hasDigit(t.text) && [isNumberOfAThing, opensNothing].some((is) => is(text, span(list, i, i))))
  );
}
/** "The gate closes at 1830", "a new lock for under 150": when it is, and what it may cost. */
function isTimeOrPrice(list: readonly Token[], i: number): boolean {
  const [t, before] = [list[i]!, bare(list[i - 1]?.text ?? '')];
  if (BEFORE_A_TIME.test(before) && isTimeLike(t.text.replace(/[.,;:!?)]+$/, ''))) return true;
  return OF_A_PRICE.test(before) && /^\d{2,5}[.,;:!?)]*$/.test(t.text);
}
/** "Give me a password with 20 characters" */
const OF_A_VALUE =
  /^(?:characters?|chars?|digits?|letters?|symbols?|zeichen|ziffern|stellen|buchstaben|car[aá]cteres|caractères|cifras?|dígitos?|letras?|chiffres?|lettres?|caratteri|cifre|lettere|tekens|cijfers)$/;
/** "Expires in 2027" */
const isYear = (said: string, before: Token | undefined): boolean =>
  /^(?:19|20)\d\d$/.test(said) &&
  /^(?:in|since|from|until|by|bis|seit|von|en|desde|hasta|depuis|dal)$/.test(bare(before?.text ?? ''));

/** "17,99", "28012 Madrid", "10115 Berlin": what a thing costs, and where somebody lives. */
const isPriceOrTown = (said: string, list: readonly Token[], i: number): boolean =>
  /^\d{1,4}[.,]\d\d$/.test(said) ||
  (/^\d{5}$/.test(said) && /^\p{Lu}\p{Ll}{2,}/u.test(list[i + 1]?.text ?? '') && !endsClause(list[i]!));

/** From the start of a sentence to its end, as places in the list. */
function* sentences(text: string, list: readonly Token[]): Generator<{ from: number; to: number }> {
  let from = 0;
  for (const [i, t] of list.entries()) {
    const isLast = i === list.length - 1;
    if (!isLast && !endsClause(t) && !text.slice(t.end, list[i + 1]!.start).includes('\n')) continue;
    yield { from, to: i };
    from = i + 1;
  }
}

/** What is said of a password, and no password: "the hulu one is wrong again". */
const isRemark = (list: readonly Token[], i: number): boolean => {
  const w = bare(list[i]?.text ?? '');
  return ABOUT_A_VALUE.has(w) || SAID_OF_IT.has(w) || WHERE.test(w) || /ing$/.test(w);
};
/** Who has it, or where it is kept. */
const WHERE =
  /^(?:with|by|for|from|inside|somewhere|nowhere|behind|there|mit|bei|von|für|hinter|dort|con|de|para|por|detrás|allí|avec|chez|pour|derrière|per|dietro|met|bij|voor)$/;
/** Where a new thought begins in a sentence. */
const BREAKS = /^(?:and|but|or|so|then|und|aber|oder|y|pero|et|mais|e|ma|en|maar)$/;
/** "And it ends in 40TR", "plus 88": what leads on to the rest of a value. */
const REST =
  /^(?:u[hm]+m?|h?mm+|er|well|oh|ok|okay|right|yes|yeah|like|sorry|äh|ähm|also|pues|euh|after|that|next|it|ends?|ending|starts?|begins?|in|with|plus|the|rest|last|first|second|other|part|half|ones?|two|endet|auf|hinten|der|die|das|termina|empieza|en|el|la|lo|finit|par|le)$/;
/** "Just say magnolia at the desk", "sag einfach Magnolie". */
const TOLD = /^(?:say|says|sag|sagt|sagen|decir|decid|dis|dites|dire|dica|zeg)$/;
/** "The printer says paper jam" tells what somebody or something said, and gives nobody a word to say. */
const REPORTS = /^(?:says|sagt|dit|dice|zegt)$/;
/** What leads on to the value behind either: "is still", "lautet immer noch", "sag einfach". */
const isOnTheWay = (word: string): boolean =>
  !WHERE.test(word) && [LINK, TOLD, STILL, JUST].some((r) => r.test(word));
const JUST = /^(?:just|simply|einfach|nur|bloß|simplement|juste|solo|gewoon)$/;

/** "The word is", "our safe word is": a word that somebody has to say or type. */
const A_WORD =
  /(?<!\p{L})(?:the word|(?:pass|safe|magic|secret|code)[ -]?(?:word|phrase)|losungswort|codewort|palabra (?:clave|secreta|mágica)|mot secret)(?!\p{L})/iu;
/** "My hulu one is", "Kim's netflix one is": the one for that, and what else has one than a login? */
const ONE_FOR_IT = /(?<!\p{L})(?:my|our|your|his|her|their|\p{L}+['’]s) (?:\S+ ){1,3}one(?: \S+){0,4}$/iu;
/**
 * Whether these words name a secret that can be a plain word. "My laptop is dead", "the wifi key is upstairs" say something
 * of a thing: such a word is in doubt, and a doubt alone holds nothing back. "The word game was fun": what was is told,
 * unless it is a password.
 */
function saysSecretWord(said: string, link: string): boolean {
  if (tokens(said).some((t) => isPasswordWord(bare(t.text)))) return true;
  return link !== 'was' && (A_WORD.test(said) || (ONE_FOR_IT.test(said) && NAMES_A_SERVICE.test(said)));
}

/**
 * "My hulu one is marigold and lunch was great": the words behind an "is" that a sentence has for the name of a secret,
 * when nothing in them looks like a value. `hold`: one word behind the last of them, and only one that people do not say
 * all day, "netflix is still on dads mail, the word is pumpernickel".
 */
function behindName(
  text: string,
  list: readonly Token[],
  { from, to }: { from: number; to: number },
  how: How,
  { isKnown = false, follows = false }: About,
): Token[] {
  if (list[to]!.text.endsWith('?')) return [];
  const starts: number[] = [];
  // "And then 4 left": the rest of what the message before began.
  if (follows) {
    let first = from;
    while (first < to && GOES_ON.some((r) => r.test(bare(list[first]!.text)))) first++;
    starts.push(first);
  }
  let begin = from;
  for (let i = from; i < to; i++) {
    const word = bare(list[i]!.text);
    // In a story the name of what it opens stands sentences before: "the account was locked, emil had set it to dinosaur".
    const said = text.slice(how === 'ask' ? 0 : list[begin]!.start, list[i]!.end);
    const isLink = i > from && LINK.test(word) && (isKnown || isNamed(said));
    const isTold = TOLD.test(word) && (how === 'ask' || !REPORTS.test(word));
    const sentence = text.slice(list[from]!.start, list[i]!.end);
    if (isLink || (isTold && isNamed(sentence))) {
      let next = i + 1;
      while (next < to && isOnTheWay(bare(list[next]!.text))) next++;
      const isSaid = isLink ? saysSecretWord(said, word) : namesLock(list, from, i);
      if (how === 'ask' || (isSaid && !isWhereToSignIn(sentence, list[next]!))) starts.push(next);
      begin = Math.min(next, to);
      i = next - 1;
    } else if (BREAKS.test(word) || /[,;]$/.test(list[i]!.text)) begin = i + 1 <= to ? i + 1 : begin;
  }
  if (how === 'ask') return starts.flatMap((i, n) => clauses(text, list, i, (starts[n + 1] ?? to + 1) - 1));
  return starts
    .filter((i) => i <= to && !isOpen(text, list, i, how) && !isRemark(list, i) && !isOrdinary(list[i]!.text))
    .slice(-1)
    .map((i) => span(list, i, i));
}
/** "It is safe to travel", "stay safe": how somebody is, and nothing that has a door. */
const isSafeAndSound = (last: string, next: string): boolean =>
  /^(?:is|are|was|be|been|it|it's|it’s|feel|feels|stay|keep|get|got|home|not|so|very|perfectly|totally|completely|arrived?)$/.test(
    last,
  ) || /^(?:to|travels?|trip|journey|flight|and|for|enough|side|bet|space|place|distance)$/.test(next);
/** "The key points", "my key contact": what matters most. A key that opens something has none of these behind it. */
const OF_A_KEY =
  /^(?:is|was|are|for|to|of|in|on|at|from|with|under|behind|still|now|has|and|code|codes|number|safe|box|pad|id|card)$/;
/**
 * A word for something that lets somebody in, and not for another thing of that name: an area code, a door price. The number
 * of an account or a paper is known to others, and code takes the forms of those itself.
 */
const namesLock = (list: readonly Token[], from: number, to: number): boolean =>
  list.some((t, i) => {
    if (i < from || i > to) return false;
    const cue = cueOf(bare(t.text));
    const [last, next] = [list[i - 1], list[i + 1]].map((x) => bare(x?.text ?? ''));
    const word = bare(t.text);
    const isAlone = i === list.length - 1 || /[.,;:!?=]$/.test(t.text);
    if (word === 'question' && !/^(?:security|secret|recovery)$/.test(last ?? '')) return false;
    if (word === 'safe' && isSafeAndSound(last ?? '', isAlone ? '' : (next ?? ''))) return false;
    if (word === 'key' && !isAlone && !OF_A_KEY.test(next ?? '') && !hasDigit(next ?? '')) return false;
    return (
      cue !== undefined &&
      !/^(?:identity|bank|membership)$/.test(cue.kind) &&
      !OTHER_BEFORE.has(last ?? '') &&
      !OTHER_AFTER.has(next ?? '')
    );
  });

const GOES_ON = [BREAKS, REST, LINK, STILL, JUST];

/** "Admin and thunder road, the camera": each thought behind the "is" by itself, as any of them can be the value. */
function clauses(text: string, list: readonly Token[], from: number, to: number): Token[] {
  const out: Token[] = [];
  let begin = from;
  for (let i = from; i <= to; i++) {
    const isBreak = BREAKS.test(bare(list[i]!.text));
    // "And book me a table": an order, and no second thought of what the value is.
    if (isBreak && goesOn(list, i) === 'job') {
      if (i > begin && !isOpen(text, list, begin, 'ask') && !isRemark(list, begin))
        out.push(span(list, begin, Math.min(i - 1, begin + MOST_WORDS - 1)));
      return out;
    }
    // "It is pomegranate, cancel august please"
    const isOrder = /,$/.test(list[i]!.text) && i < to && goesOn(list, i + 1) === 'job';
    if (!isBreak && i < to && !/[,;:]$/.test(list[i]!.text)) continue;
    const end = isBreak ? i - 1 : i;
    if (end >= begin && !isOpen(text, list, begin, 'ask') && !isRemark(list, begin))
      out.push(span(list, begin, Math.min(end, begin + MOST_WORDS - 1)));
    if (isOrder) return out;
    begin = i + 1;
  }
  return out;
}

/**
 * The places to hold back. `hold`: what has a clear sign of a secret, a made-up word or a number in one sentence with the
 * word for a lock or a password, what is given for a sign-in, and the words of a wallet. The owner may undo it at any time.
 * `ask`: what the reader is asked about, place by place; `isKnown`: there is a secret in this message, `follows`: there was
 * one just before.
 */
export function held(text: string, taken: readonly Place[], how: How, about: About = {}): Place[] {
  const said = [...text.matchAll(STANDS_FOR_ANOTHER)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }));
  const closed = [...taken, ...said];
  const isFree = (p: Place): boolean => !closed.some((c) => c.start < p.end && p.start < c.end);
  const blank = said.reduce(
    (t, p) => t.slice(0, p.start) + '.'.repeat(p.end - p.start) + t.slice(p.end),
    text,
  );
  const list = tokens(blank);
  const out: Place[] = [];
  for (const { from, to } of sentences(blank, list)) {
    const sentence = blank.slice(list[from]!.start, list[to]!.end);
    if (how === 'hold') out.push(...givenForSite(blank, list, { from, to }).filter(isFree));
    const before = out.length;
    const isClear = how === 'ask' || namesLock(list, from, to);
    for (let i = from; isClear && i <= to; i++) {
      if (!isValueLike(list, i) && !(isInWords(list[i]) && i > from && isInWords(list[i - 1]))) continue;
      // "McKinsey", "iPhone". Behind the word for a password code takes such a one by itself.
      if (how !== 'ask' && !isInWords(list[i]) && isWrittenAsName(list[i]!.text)) continue;
      const place = span(list, i, i);
      if (place.end > place.start && isFree(place) && !isOpen(blank, list, i, how)) out.push(place);
    }
    const single = ONE_BY_ONE.exec(sentence);
    if (isClear && single !== null) {
      const start = list[from]!.start + single.index;
      out.push({ start, end: start + single[0].length });
    }
    const isAbout = about.isKnown === true || about.follows === true || isNamed(blank);
    // "The licence plate is": a word that else names a secret, and here another thing.
    const isOther =
      !isClear &&
      !NAMES_A_SERVICE.test(sentence) &&
      list.slice(from, to + 1).some((t) => cueOf(bare(t.text)) !== undefined);
    if (how === 'ask' ? !isAbout : !isNamed(sentence) || isOther || out.length > before) continue;
    out.push(...behindName(blank, list, { from, to }, how, about).filter(isFree));
  }
  if (how === 'ask' && about.isKnown === true) out.push(...inAList(blank, list));
  if (how === 'hold') out.push(...mayBeOfAList(blank).filter(isFree));
  return together(blank, out.filter(isFree));
}

/** "Bank app: 448812. Email: tuliptree": where one line of a list has a value, the others have one too. */
const IN_A_LIST = /(?<=^|[\n.,;]\s*)\p{L}[\p{L}' -]{1,30}:\s+(?=\S)/gu;
function inAList(text: string, list: readonly Token[]): Token[] {
  const labels = [...text.matchAll(IN_A_LIST)].map((m) => m.index + m[0].length);
  if (labels.length < 2) return [];
  return labels.flatMap((start) => {
    const from = list.findIndex((t) => t.start >= start);
    if (from < 0 || isOpen(text, list, from, 'ask') || isRemark(list, from)) return [];
    let to = from;
    while (
      to + 1 < list.length &&
      !endsClause(list[to]!) &&
      !text.slice(list[to]!.end, list[to + 1]!.start).includes('\n')
    )
      to++;
    return to - from < MOST_WORDS ? [span(list, from, to)] : [];
  });
}

/** Places side by side are one. */
export function together(text: string, places: readonly Place[]): Place[] {
  const out: Place[] = [];
  for (const { start, end } of [...places].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = out.at(-1);
    if (last !== undefined && /^[\s,.-]*$/.test(text.slice(last.end, start)))
      last.end = Math.max(last.end, end);
    else out.push({ start, end });
  }
  return out.slice(0, MOST_HELD);
}
