import { cueOf } from './cues.ts';
import type { Found } from './kinds.ts';

/*
 * The number of a line in a list, of a close of a connection, or the rights of a folder. Each stands beside a word that
 * can name a lock or an account as well, and it is no secret. In doubt it is one: a word for a place, a lock or a card
 * near by is enough.
 */

const NUMBER = /^\d{3,6}$/;
const NO = String.raw`(?:(?:nos?\.?|numbers?|nr\.?)\s+)?#?`;
const AND = String.raw`\s*(?:,|and|or|to|&|-|–)\s*(?:entry\s+)?`;
/** "entries 938 and 1036", "entry 1036, 1134": the last one is of the same list. */
const MORE = String.raw`(?:\d{1,6}${AND})`;
/** The list of changes of a program: no house has one. */
const OF_CHANGES = new RegExp(
  String.raw`(?<!\p{L})(?:CHANGES|[Cc]hangelog)(?:\.md)?[\x60*")]{0,3}[,:]?\s+entr(?:y|ies)\s+${NO}${MORE}*$`,
  'u',
);
/** One that is to be looked up, that a log or a file has, or that stands in brackets: also how one tells of a building. */
const OF_A_LIST = new RegExp(
  String.raw`(?:[([]\s*|(?<!\p{L})(?:(?:see|cf\.?|log|logbook|journal|diary|ledger|index|[\w-]+\.(?:md|txt|csv|log)[\x60*")]{0,3})[,:]?|in|under|from|since|until|after|before|as of)\s+)entry\s+${NO}${MORE}*$`,
  'iu',
);
/** More than one. "Both entries 4821" are two doors with one code. */
const ENTRIES = String.raw`(?<!\p{L})(?<!(?:both|all|two|three|the)\s+)entries\s+${NO}`;
const LAST_OF_ENTRIES = new RegExp(`${ENTRIES}${MORE}+$`, 'iu');
const FIRST_OF_ENTRIES = new RegExp(`${ENTRIES}$`, 'iu');
const GOES_ON = new RegExp(String.raw`^${AND}\d{1,6}(?!\d)`, 'iu');

const PLACE =
  /^(?:flats?|apartments?|apt|buildings?|house|home|office|studio|street|road|avenue|floor|stairs?|staircase|hall|hallway|lobby|address|tenants?|neighbou?rs?|buzz(?:er)?|bell|ring|key|keys|front|back|side|rear|main|parking|courtyard|hotel|airbnb|rental|doors|gates)$/;
/** How somebody comes in: "we get in from entry 4821". */
const COMES = /^(?:gets?|got|lets?|comes?)$/;
/** What has a PIN or a code, beyond the names of a lock. */
const OF_MONEY = /^(?:banks?|cards?|pins|debit|credit|atm|cash|visa|mastercard)$/;

const ENDS = /[.!?;]\s|\n\s*\n|\|/;
/** Its sentence before the number and after it, as far as `far` characters. */
const before = (text: string, f: Pick<Found, 'start'>, far = 160): string =>
  text
    .slice(Math.max(0, f.start - far), f.start)
    // "Entry no. 1048": this point ends no sentence.
    .replace(/(?<!\p{L})(nos?|nr|cf)\.(?=\s)/giu, '$1 ')
    .split(ENDS)
    .at(-1) ?? '';
const after = (text: string, f: Pick<Found, 'end'>, far = 60): string =>
  text.slice(f.end, f.end + far).split(ENDS)[0] ?? '';
const wordsOf = (said: string): string[] => said.toLowerCase().match(/[\p{L}-]+/gu) ?? [];
const isOfALock = (w: string): boolean => cueOf(w)?.kind === 'code' || cueOf(w)?.kind === 'card';

/** `itself` is the word that the pattern has read. */
const isOfAPlace = (words: readonly string[], itself: string): boolean =>
  words.some((w) => w !== itself && (PLACE.test(w) || OF_MONEY.test(w) || isOfALock(w)));

/** "closes the device's sockets with code 4401", "the connection closed with code 4408", "the error frame and the close code 4426". */
const LINE = String.raw`(?:(?:web)?sockets?|connections?)`;
const CLOSES = new RegExp(
  String.raw`(?<!\p{L})(?:clos(?:e|es|ed|ing)\s+(?:[\p{L}'’]+\s+){0,3}${LINE}|${LINE}\s+(?:[\p{L}'’]+\s+){0,3}clos(?:e|es|ed|ing)|(?:${LINE}|error frame)\s+(?:[\p{L}'’]+\s+){0,3}close),?\s+(?:(?:with|and|the|a)\s+){0,2}code\s+$`,
  'iu',
);
/** The numbers that such a close can have. */
const CLOSE_CODE = /^[1-4]\d{3}$/;

/** "the folder is 0700": who may read it. Only the usual ones, and only right beside the word for them. */
const RIGHTS = /^0(?:600|640|644|700|750|755|775|777)$/;
const RIGHTS_BEFORE =
  /(?<!\p{L})(?:(?:folders?|director(?:y|ies)|files?)(?:\s+(?:is|are|has|have|of|with|at|to|stays?|mode)){0,2}\s+|(?:modes?|chmod|permissions?)(?:\s+(?:is|are|of|to))?\s*[:=]?\s*)[\x60(]?$/iu;
const RIGHTS_AFTER = /^[\x60)]?\s+(?:folders?|director(?:y|ies)|modes?|permissions?)(?!\p{L})/iu;
const isOfACard = (said: string): boolean => wordsOf(said).some((w) => OF_MONEY.test(w) || isOfALock(w));

export function isListed(text: string, f: Pick<Found, 'start' | 'end' | 'kind'>): boolean {
  const value = text.slice(f.start, f.end);
  if (!NUMBER.test(value)) return false;
  const [first, rest] = [before(text, f), after(text, f)];
  if (f.kind === 'bank')
    return (
      RIGHTS.test(value) &&
      (RIGHTS_BEFORE.test(first) || RIGHTS_AFTER.test(rest)) &&
      !isOfACard(`${first} ${after(text, f, 160)}`)
    );
  if (f.kind !== 'code') return false;
  if (OF_CHANGES.test(first)) return true;
  // What closes can be a gate all the same: then the code is of the gate.
  if (CLOSE_CODE.test(value) && CLOSES.test(first))
    return !isOfAPlace(wordsOf(`${before(text, f, 80)} ${rest}`), 'code');
  const isOfEntries = LAST_OF_ENTRIES.test(first) || (FIRST_OF_ENTRIES.test(first) && GOES_ON.test(rest));
  if (!isOfEntries && !OF_A_LIST.test(first)) return false;
  const words = wordsOf(`${first} ${rest}`);
  return !isOfAPlace(words, 'entry') && !words.some((w) => COMES.test(w));
}
