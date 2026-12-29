import { ABOUT_A_VALUE } from '../../redact/patterns.ts';
import { LINK, SAID_OF_IT, STILL, UNIT, cueOf } from '../cues.ts';
import { givenBehind, goesOn } from '../doubt.ts';
import { isClockOrSize } from '../locks.ts';
import { givesNext } from '../next-sentence.ts';
import { isOtherFigure, isPlainThing } from '../ordinary.ts';
import { hasPhoneForm, isPhone } from '../phone.ts';
import { isNumberOfAThing } from '../reference.ts';
import { ONE_BY_ONE, isInWords, isNamed, isValueLike } from '../suspect.ts';
import { type Token, bare, endsClause, hasDigit, isAddress, span, tokens } from '../text.ts';
import { mayBeOfAList } from '../word-list.ts';

/*
 * What is held back from the cloud model while nobody has read the message: the parts of it that could be a value. The
 * rest goes on, so the turn does not wait. What the reader then finds to be none comes back into the message.
 */

interface Place {
  start: number;
  end: number;
}

/** While the reader still reads, when nobody will read, and what the reader is asked about place by place. */
type How = 'late' | 'unread' | 'ask';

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
    (hasDigit(t.text) && UNIT.test(next)) ||
    (/^\d{1,3}$/.test(said) && OF_A_VALUE.test(next)) ||
    (how !== 'ask' && /\p{L}/u.test(said) && isPlainThing(said)) ||
    isPriceOrTown(said, list, i) ||
    isYear(said, list[i - 1]) ||
    (hasDigit(t.text) && isNumberOfAThing(text, t, list))
  );
}
/** "What can somebody open with my MacBook": written so by who makes it. Behind an "is" it can be a value all the same. */
const isDevice = (t: Token): boolean => /^(?:i(?:phone|pad|pod|mac)|macbook|airpods?)$/.test(bare(t.text));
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
/** What leads on to the value behind either: "is still", "lautet immer noch", "sag einfach". */
const isOnTheWay = (word: string): boolean =>
  !WHERE.test(word) && [LINK, TOLD, STILL, JUST].some((r) => r.test(word));
const JUST = /^(?:just|simply|einfach|nur|bloß|simplement|juste|solo|gewoon)$/;

/**
 * "My hulu one is marigold and lunch was great": the words behind an "is" that a sentence has for the name of a secret,
 * when nothing in them looks like a value. `late`: behind each of them, as the words come back with the answer. Else
 * behind the last, "netflix is still on dads mail, the word is pumpernickel", and no remark.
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
  const sites: Token[] = [];
  // "And then 4 left": the rest of what the message before began.
  if (follows) {
    let first = from;
    while (first < to && GOES_ON.some((r) => r.test(bare(list[first]!.text)))) first++;
    starts.push(first);
  }
  let begin = from;
  let namesSite = false;
  for (let i = from; i < to; i++) {
    const word = bare(list[i]!.text);
    // In a story the name of what it opens stands sentences before: "the account was locked, emil had set it to dinosaur".
    const said = text.slice(how === 'ask' ? 0 : list[begin]!.start, list[i]!.end);
    const isLink = i > from && LINK.test(word) && (isKnown || isNamed(said));
    if (isLink || (TOLD.test(word) && isNamed(text.slice(list[from]!.start, list[i]!.end)))) {
      let next = i + 1;
      while (next < to && isOnTheWay(bare(list[next]!.text))) next++;
      if (how !== 'ask' && isWhereToSignIn(text.slice(list[from]!.start, list[i]!.end), list[next]!)) {
        namesSite = true;
        if (!isBareSite(list[next]!)) sites.push(span(list, next, next));
        next++;
      } else starts.push(next);
      begin = Math.min(next, to);
      i = next - 1;
    } else if (BREAKS.test(word) || /[,;]$/.test(list[i]!.text)) begin = i + 1 <= to ? i + 1 : begin;
  }
  // "Hulu marigold": nothing links the two.
  const cue = list.findLastIndex((t, i) => i >= from && i < to && cueOf(bare(t.text)) !== undefined);
  if (starts.length === 0 && !namesSite && cue >= 0 && how === 'late') starts.push(cue + 1);
  if (how === 'ask') return starts.flatMap((i, n) => clauses(text, list, i, (starts[n + 1] ?? to + 1) - 1));
  const open = starts.filter((i) => !isOpen(text, list, i, how));
  const last = how === 'late' ? open : open.filter((i) => !isRemark(list, i)).slice(-1);
  return [...sites, ...last.map((i) => span(list, i, Math.min(to, i + MOST_WORDS - 1)))];
}

/**
 * "Sign in to https://shop.example.com": the site itself, and no value. Without it no bot knows where to sign in. An
 * address with a path, a question or a name in it may hold one, so it waits. What comes behind either is looked at by
 * itself (`givenBehind`).
 */
const isWhereToSignIn = (before: string, t: Token): boolean =>
  /(?<!\p{L})(?:sign|log) ?in to$/iu.test(before) && SITE.test(t.text);
const SITE = /^(?:https?:\/\/)?(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?[.,:;!?]?$/i;
/** "After you sign in to … turn off all newsletters": the site ends the first clause, and an order can follow. */
const IN_A_CLAUSE =
  /^(?:after|as soon as|before|if|now that|once|when|whenever|while) (?:i|we|you)(?!\p{L})/iu;
const isBareSite = (t: Token): boolean => /^(?:https?:\/\/)?[^/?#]+\/?[.,:;!?]?$/i.test(t.text);
/**
 * What stands behind such a site and may be the login for it, also in a question: "can you sign in to … with …?" Nobody
 * can say which of these words is the value, so all of them wait, however ordinary they are.
 */
function behindSite(
  text: string,
  list: readonly Token[],
  { from, to }: { from: number; to: number },
): Token[] {
  for (let i = from + 1; i <= to; i++) {
    const before = text.slice(list[from]!.start, list[i - 1]!.end);
    if (!isWhereToSignIn(before, list[i]!)) continue;
    if (i === to) return below(text, list, to + 1);
    const at = givenBehind(list, i + 1, to, IN_A_CLAUSE.test(before) || undefined);
    if (at !== null) return each(list, at, to);
  }
  return [];
}
/** Each word by itself, without the address of a person. */
const each = (list: readonly Token[], from: number, to: number): Token[] =>
  list.slice(from, to + 1).flatMap((t, n) => (isAddress(t.text) ? [] : [span(list, from + n, from + n)]));
/** A name and a password on the lines below the site, up to the first line that says something. */
const MOST_LINES = 3;
function below(text: string, list: readonly Token[], first: number): Token[] {
  const out: Token[] = [];
  const isNewLine = (i: number): boolean => text.slice(list[i - 1]!.end, list[i]!.start).includes('\n');
  for (let [from, lines] = [first, 0]; from < list.length && lines < MOST_LINES; lines++) {
    if (!isNewLine(from)) break;
    let to = from;
    while (to + 1 < list.length && !isNewLine(to + 1)) to++;
    const isTooLong = to - from >= MOST_WORDS || (to > from && list[to]!.text.endsWith('?'));
    const at = isTooLong ? null : givenBehind(list, from, to, true);
    if (at === null) break;
    out.push(...each(list, at, to));
    from = to + 1;
  }
  return out;
}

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
 * The places to hold back. `late`: the reader will still answer, so whatever could be a value waits for it. `unread`:
 * nobody will, so only what stands in one sentence with the name of a secret stays back, and the owner may undo it at any
 * time. `ask`: what the reader is asked about, place by place; `isKnown`: there is a secret in this message, `follows`: there
 * was one just before.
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
  // What the sentence before a value names is asked about, but held only while somebody will say what it is.
  const given = how === 'late' ? givesNext(blank, list) : [];
  for (const { from, to } of sentences(blank, list)) {
    const sentence = blank.slice(list[from]!.start, list[to]!.end);
    const names = isNamed(sentence);
    if (how !== 'ask') out.push(...behindSite(blank, list, { from, to }).filter(isFree));
    if (how === 'unread' && !names) continue;
    const before = out.length;
    for (let i = from; i <= to; i++) {
      if (!isValueLike(list, i) && !(isInWords(list[i]) && i > from && isInWords(list[i - 1]))) continue;
      if (how !== 'ask' && isDevice(list[i]!)) continue;
      const place = span(list, i, i);
      if (place.end > place.start && isFree(place) && !isOpen(blank, list, i, how)) out.push(place);
    }
    const single = ONE_BY_ONE.exec(sentence);
    if (single !== null) {
      const start = list[from]!.start + single.index;
      out.push({ start, end: start + single[0].length });
    }
    if (
      how === 'ask'
        ? about.isKnown !== true && about.follows !== true && !isNamed(blank)
        : !names || out.length > before
    ) {
      const at = given.find((g) => from < g.from && g.to === to);
      if (at !== undefined && out.length === before && !isRemark(list, at.from))
        out.push(...[span(list, at.from, Math.min(to, at.from + MOST_WORDS - 1))].filter(isFree));
      continue;
    }
    out.push(...behindName(blank, list, { from, to }, how, about).filter(isFree));
  }
  if (how === 'ask' && about.isKnown === true) out.push(...inAList(blank, list));
  if (how === 'late') out.push(...mayBeOfAList(blank).filter(isFree));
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
