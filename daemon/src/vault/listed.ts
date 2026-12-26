import { cueOf } from './cues.ts';
import type { Found } from './kinds.ts';

/*
 * The number of a line in a list, of a close of a connection, or the rights of a folder. Each stands beside a word that
 * can name a lock or an account as well, and it is no secret. In doubt it is one: a word for a place near by is enough.
 */

const NUMBER = /^\d{3,6}$/;
const NO = String.raw`(?:(?:nos?\.?|numbers?|nr\.?)\s+)?#?`;
/** "entries 938 and 1036", "entry 1036, 1134": the last one is of the same list. */
const MORE = String.raw`(?:\d{1,6}\s*(?:,|and|or|to|&|-|–)\s*(?:entry\s+)?)*$`;
/** Only of a list: more than one, one that is to be looked up, and one that a file or a log has. */
const OF_A_LIST = new RegExp(
  String.raw`(?<!\p{L})(?:entries|(?:see|cf\.?|changes|log|logbook|journal|diary|changelog|ledger|index|[\w-]+\.(?:md|txt|csv|log)[\x60*")]{0,3})[,:]?\s+entry)\s+${NO}${MORE}`,
  'iu',
);
/** "(entry 1135)", "under entry 1048": also how somebody tells of a building. */
const MAYBE_OF_A_LIST = new RegExp(
  String.raw`(?:[([]\s*|(?<!\p{L})(?:in|under|from|since|until|after|before|as of)\s+)entry\s+${NO}${MORE}`,
  'iu',
);
const PLACE =
  /^(?:flats?|apartments?|apt|buildings?|house|home|office|studio|street|road|avenue|floor|stairs?|staircase|hall|hallway|lobby|address|tenants?|neighbou?rs?|buzz(?:er)?|bell|ring|key|keys|front|back|side|rear|main|get|gets|got|let|lets|come|comes|parking|courtyard|hotel|airbnb|rental)$/;
/** The rest of its sentence before the number, and a little after it. */
function around(text: string, f: Pick<Found, 'start' | 'end'>): string {
  const before = text.slice(Math.max(0, f.start - 160), f.start).split(/[.!?;]\s|\n\s*\n|\|/);
  const after = text.slice(f.end, f.end + 60).split(/[.!?;]\s|\n\s*\n|\|/);
  return `${before.at(-1) ?? ''} ${after[0] ?? ''}`;
}
const isOfAPlace = (said: string): boolean =>
  (said.toLowerCase().match(/[\p{L}-]+/gu) ?? []).some(
    (w) => w !== 'entry' && (PLACE.test(w) || cueOf(w)?.kind === 'code'),
  );

/** "closes the socket with code 4401", "the connection got the close code 4426". */
const CLOSES = /(?<!\p{L})clos(?:e|es|ed|ing)(?!\p{L})[^.!?|]{0,60}(?<!\p{L})code\s+$/iu;
const CONNECTION =
  /(?<!\p{L})(?:web)?sockets?(?!\p{L})|(?<!\p{L})connections?(?!\p{L})|(?<!\p{L})error frame(?!\p{L})/iu;
/** "the folder is 0700": who may read it. */
const RIGHTS = /^0[0-7]{3}$/;
const HAS_RIGHTS = /(?<!\p{L})(?:folders?|director(?:y|ies)|files?|modes?|chmod|permissions?)(?!\p{L})/iu;

export function isListed(text: string, f: Pick<Found, 'start' | 'end' | 'kind'>): boolean {
  const value = text.slice(f.start, f.end);
  if (!NUMBER.test(value)) return false;
  const before = text.slice(Math.max(0, f.start - 160), f.start);
  const said = around(text, f);
  if (f.kind === 'bank') return RIGHTS.test(value) && HAS_RIGHTS.test(said);
  if (f.kind !== 'code') return false;
  return (
    OF_A_LIST.test(before) ||
    (MAYBE_OF_A_LIST.test(before) && !isOfAPlace(said)) ||
    (CLOSES.test(before) && CONNECTION.test(said))
  );
}
