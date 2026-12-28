import { isReserved, isUnsaid } from '../bots/delegation/conditions.ts';
import { holdsBack } from '../bots/delegation/order-words.ts';
import { type Language, isHow } from './ordered-lists.ts';

// How far the thing itself reaches in an order (R-023). A model has quoted it, and whatever it takes in is no word for the
// bot any more: "Add Red, tomorrow, to Tickets" would go now if "tomorrow" were a second thing. So code sets the bounds.
// What stands in quotation marks is the owner's beyond doubt. Without them it is one line and one sentence, and nothing in
// it may say when, how or whether. Behind a colon that holds only for what comes after a comma, as a text plainly begins
// there. A list has its "and", or a line for each thing.

export interface Span {
  from: number;
  to: number;
}
/** A thing of the order, where the message has it. */
export interface Quoted extends Span {
  /** As two are compared. */
  value: string;
  /** As it stands there. */
  raw: string;
  isMarked: boolean;
  /** A line with a dash or a number before it. */
  isPoint: boolean;
  /** It comes right behind a colon, or behind "called". */
  isLed: boolean;
}

const MOST_WORDS = 60;
/** A thing in the middle of a sentence, one in a row, and a line without a mark before it. */
const MOST = { inside: 12, item: 4, line: 8 } as const;

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}\p{M}'-]+/gu) ?? [];
/** It says when, how or whether. */
const isSign = (w: string, l: Language): boolean =>
  l.when.has(w) || l.no.has(w) || l.stops.has(w) || isHow(w, l);
/** What begins with it could be about the order. */
const isTurn = (w: string, l: Language): boolean => isSign(w, l) || l.depends.has(w);

/** Another sentence follows. "Dr. Lee" and "e.g. milk" are none. */
const goesOn = (raw: string): boolean =>
  /[.!?…]["'”»)]*\s+\S/u.test(
    raw.replaceAll(/(?<!\p{L})(?:dr|mr|mrs|ms|prof|st|e\.g|i\.e|z\.b|p\.m|a\.m|approx|vs|sra?)\.\s/giu, 'x '),
  );
/** "at 7", "um 7": that could be when the bot is to do it. */
const AT_A_TIME = /(?<!\p{L})(?:at|um|à|às|alle|om|las)\s+\d/iu;
const BUT = new Set(['but', 'aber', 'mais', 'pero', 'ma', 'mas', 'maar']);

/** What follows a comma could be for the bot: "Red, but only if Max agrees", "Red, tomorrow". */
function isAside(clause: string, l: Language): boolean {
  const all = wordsIn(clause);
  const [first = ''] = BUT.has(all[0] ?? '') ? all.slice(1) : all;
  return isReserved(clause) || isTurn(first, l) || (all.length <= 3 && all.some((w) => isSign(w, l)));
}
const clausesOf = (raw: string): string[] => raw.split(/[,;:–—()]|\s-\s/u);
const withoutFirst = (raw: string): string => raw.replace(/^\s*\S+\s*/u, '');

/** Behind a colon: the first line and sentence, without what could be an aside. */
function isText(raw: string, receivers: readonly string[], l: Language): boolean {
  const tail = withoutFirst(raw);
  return (
    !isReserved(tail) &&
    !holdsBack(tail, receivers) &&
    // "Reply to Ann: tomorrow" could be either.
    !wordsIn(raw).every((w) => l.when.has(w) || l.stops.has(w) || isHow(w, l)) &&
    !clausesOf(raw)
      .slice(1)
      .some((c) => isAside(c, l))
  );
}
/** Within the sentence of the order: nothing in it says when, how or whether. */
function isPhrase(raw: string, receivers: readonly string[], l: Language): boolean {
  const all = wordsIn(raw);
  const [first = '', second = ''] = all;
  // "Don't forget milk" begins as a thing to do does. So does "Check the oven".
  const isReminder = /^(?:don't|do)$/.test(first) && /^(?:not|forget)$/.test(second);
  const rest = all.slice(isReminder ? (first === 'do' ? 3 : 2) : 1);
  return (
    all.length <= MOST.inside &&
    !isReserved(raw) &&
    !holdsBack(raw, receivers) &&
    !AT_A_TIME.test(raw) &&
    (isReminder || !isTurn(first, l) || (l.stops.has(first) && rest.length > 0)) &&
    !rest.some((w) => isTurn(w, l) || l.detail.has(w))
  );
}
/** One of several in a row. What is said of the owner or the bot is no thing. */
function isItem(raw: string, l: Language): boolean {
  const all = wordsIn(raw);
  return (
    /^[\p{L}\p{N}\p{M}' -]+$/u.test(raw) &&
    all.length <= MOST.item &&
    !l.adds.has(all[0] ?? '') &&
    !l.sends.has(all[0] ?? '') &&
    !all.some((w) => isTurn(w, l) || l.detail.has(w) || l.who.has(w))
  );
}
/** One of several with a line for each. */
function isLine(x: Quoted, isFirst: boolean, receivers: readonly string[], l: Language): boolean {
  const { raw } = x;
  if (!isText(raw, receivers, l) || goesOn(raw)) return false;
  if (!isFirst && (isReserved(raw) || holdsBack(raw, receivers))) return false;
  if (x.isPoint) return true;
  const all = wordsIn(raw);
  const [first = '', last = ''] = [all[0], all.at(-1)];
  return (
    all.length <= MOST.line &&
    !(isTurn(first, l) || l.detail.has(first) || l.adds.has(first) || l.sends.has(first)) &&
    !isUnsaid(raw) &&
    !isSign(last, l) &&
    !all.some((w) => l.who.has(w))
  );
}

const ENDS = /^[^\S\n]*[.!?…]*[^\S\n]*(?:\n|$)|^[.!?…]+\s/u;
/** Whether these are several things: nothing else stands between them, and none of them could be a word for the bot. */
export function isList(
  text: string,
  things: readonly Quoted[],
  receivers: readonly string[],
  l: Language,
  possible: readonly Language[],
): boolean {
  const [first, last] = [things[0], things.at(-1)];
  if (first === undefined || last === undefined || first === last) return false;
  const between = things.slice(1).map((x, i) => text.slice(things[i]?.to ?? 0, x.from));
  if (between.every((g) => /^[,;]?[^\S\n]*\n\s*$/u.test(g)))
    return (
      /(?:^|[:\n])\s*$/u.test(text.slice(0, first.from)) &&
      ENDS.test(text.slice(last.to)) &&
      things.every((x) => x.isMarked || possible.every((lang) => isLine(x, x === first, receivers, lang)))
    );
  const and = `(?:${[...l.joins].join('|')})`;
  const isRow = between.every((g) => new RegExp(`^\\s*(?:,|,?\\s*${and})\\s*$`, 'iu').test(g));
  if (!isRow) return false;
  if (things.every((x) => x.isMarked)) return true;
  // "Red, tomorrow, to Tickets" has no "and", and "Red, and tomorrow, to Tickets" goes on behind a comma.
  return (
    new RegExp(`${and}\\s*$`, 'iu').test(between.at(-1) ?? '') &&
    !/^\s*,/u.test(text.slice(last.to)) &&
    things.every((x) => x.isMarked || possible.every((lang) => isItem(x.raw, lang)))
  );
}
/** Whether all of it is the thing itself, and nothing in it a word for the bot. */
export function isWholeThing(text: string, x: Quoted, receivers: readonly string[], l: Language): boolean {
  if (x.isMarked) return true;
  if (x.raw.includes('\n') || goesOn(x.raw) || wordsIn(x.raw).length > MOST_WORDS) return false;
  const isEnd = (x.isLed || x.isPoint) && ENDS.test(text.slice(x.to));
  return isEnd ? isText(x.raw, receivers, l) : isPhrase(x.raw, receivers, l);
}
