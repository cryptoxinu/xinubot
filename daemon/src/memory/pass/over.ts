import { amountsIn, predicateOf, spoken } from '../predicates.ts';
import { UNSPACED, holds, plain } from '../tombstones.ts';
import type { Fact } from '../types.ts';
import { clausesOf, sentencesOf } from './own-words.ts';
import { type Place, saysLittle } from './phrases.ts';

/** Kinds of things that come to an end by being paid, kept or called off. */
export const MATTERS = ['debt', 'appointment', 'trip'] as const;

const SETTLED = new RegExp(
  [
    '(?<!\\p{L})(?:paid|pays?|gave|given|sent) (?:(?!not )\\p{L}+ ){0,4}?back(?!\\p{L})',
    '(?<!\\p{L})(?:repaid|refunded|cancell?ed|settled(?! (?:on|in|down|for))|returned(?! (?:to|from|home)))(?!\\p{L})',
    '(?<!\\p{L})paid (?:it |them |that )?(?:off|in full)(?!\\p{L})',
    "(?:(?<!\\p{L})(?:is|are|was|were|been|all)|['’]s) (?:now |all |already |finally )?(?:done|paid|over|called off|off)(?!\\p{L})",
    '(?<!\\p{L})(?:called|call) (?:it |that |the \\p{L}+ )?off(?!\\p{L})',
    // The same in the languages in which most owners write.
    '(?<!\\p{L})(?:zurückgezahlt|zurückbezahlt|zurückgegeben|beglichen|abbezahlt|bezahlt|erledigt|storniert|abgesagt)(?!\\p{L})',
    '(?<!\\p{L})(?:devuelto|devolví|pagad[oa]|saldad[oa]|cancelad[oa]|remboursée?|réglée?|annulée?|rimborsat[oa]|pagat[oa]|annullat[oa])(?!\\p{L})',
  ].join('|'),
  'iu',
);
/** It has not happened yet, or not at all, or only a part of it has. */
const NOT_YET =
  /(?<!\p{L})(?:not|never|will|shall|would|should|must|might|may|want|have to|has to|need|needs|going to|if|when|until|once|half|part|some|most|partly|almost|nicht|noch|wird|werde|no|aún|pas|non)(?!\p{L})|n['’]t(?!\p{L})|['’]ll(?!\p{L})|\?\s*$/iu;

/** Whether a clause says of something that it is settled, paid back, returned, cancelled or done. */
export const saysOver = (clause: string): boolean => SETTLED.test(clause) && !NOT_YET.test(clause);

/** Whether an item says nothing but that: "cancelled", "all paid back". */
export const isOnlyOver = (value: string): boolean =>
  value === '' || (value.split(/\s+/).length <= 4 && amountsIn(value).length === 0 && ENDS.test(value));
const ENDS =
  /(?<!\p{L})(?:paid|repaid|settled|cancell?ed|returned|refunded|done|over|off|back|zurückgezahlt|beglichen|bezahlt|erledigt|storniert|abgesagt|pagad[oa]|cancelad[oa]|remboursée?|réglée?|annulée?|pagat[oa])(?!\p{L})/iu;

/** The clauses in which a thing is said, with the end of the sentence, which can make a question of it. */
export function clauseOf(words: string, at: Place | null): string {
  const sentence =
    at === null ? undefined : sentencesOf(words).find((s) => s.start < at.end && at.start < s.end);
  if (at === null || sentence === undefined) return words;
  const parts = clausesOf(sentence.text).filter(
    (c) => sentence.start + c.start < at.end && at.start < sentence.start + c.end,
  );
  const text = sentence.text.slice(parts[0]?.start ?? 0, parts.at(-1)?.end);
  return sentence.text.endsWith('?') && !text.endsWith('?') ? `${text}?` : text;
}

const ENDING = new Set(
  `longer more anymore any already true done did stopped stop ended over gone take have been there now since ago
  week month year last`.split(/\s+/),
);
const partsOf = (text: string): string[] => [
  ...new Set(
    (plain(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter(
      (w) => (w.length > 2 || UNSPACED.test(w)) && !saysLittle(w) && !/^\d+$/.test(w),
    ),
  ),
];
/** How many words of a row a clause names. An amount that is the same counts too, and another one rules the row out. */
function named(clause: string, f: Fact): number {
  const [mine, said] = [amountsIn(f.value), amountsIn(clause)].map((l) => l.map(plain));
  const isAmount = mine?.some((a) => said?.includes(a)) === true;
  if (!isAmount && (mine?.length ?? 0) > 0 && (said?.length ?? 0) > 0) return 0;
  const words = partsOf(`${f.subject === 'owner' ? '' : f.subject} ${spoken(f.predicate)} ${f.value}`);
  return words.filter((w) => holds(plain(clause), w)).length + (isAmount ? 1 : 0);
}

/**
 * The one row of these that a clause names best. What the reading takes for it counts among several that are named alike,
 * and when the clause names nothing at all: "that is no longer so".
 */
export function theOne(clause: string, rows: readonly Fact[], read: Fact | undefined): Fact | null {
  const scored = rows.map((f) => ({ f, n: named(clause, f) })).filter((s) => s.n > 0);
  if (scored.length === 0) {
    const others = partsOf(clause).filter((w) => !ENDING.has(w) && !ENDS.test(w));
    return read !== undefined && others.length === 0 ? read : null;
  }
  const best = Math.max(...scored.map((s) => s.n));
  const [one, ...more] = scored.filter((s) => s.n === best);
  if (read !== undefined && [one, ...more].some((s) => s?.f.id === read.id)) return read;
  return one !== undefined && more.length === 0 ? one.f : null;
}

/** Whether a row is one of the things that end: a debt, a date, a trip, a promise that stands, any amount of money. */
export const isMatter = (f: Fact): boolean =>
  f.kind === 'promise'
    ? f.open === true
    : MATTERS.some((m) => m === predicateOf(f.predicate)?.slug) ||
      (predicateOf(f.predicate) === undefined &&
        amountsIn(f.value).some((a) => /[$€£¥]|usd|eur|gbp/i.test(a)));
