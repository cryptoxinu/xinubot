import type { Predicate } from '../predicates.ts';
import { plain } from '../tombstones.ts';
import { placeIn } from './evidence.ts';
import { isIn } from './names.ts';

/** A share of something that is named after it: "half of my salary", "a third of the members", "ein Drittel der". */
const SHARE_OF = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[
    'half\\s+(?:of|my|our|his|her|their|the)',
    '(?:most|part|some)\\s+of',
    '(?:an?|one|two|three|four)[\\s-](?:third|quarter|fifth|tenth)s?\\s+of',
    '\\d+(?:[.,]\\d+)?\\s?(?:%|percent)\\s+of',
    '(?:hälfte|teil|(?:ein|zwei|drei|vier)\\s+(?:drittel|viertel|fünftel|zehntel)|\\d+(?:[.,]\\d+)?\\s?(?:%|prozent))\\s+(?:von|vom|der|des|mein\\p{L}*|unser\\p{L}*)',
    '(?:mitad|parte|tercio|moitié|partie|tiers|quart|metà|terzo)\\s+(?:del?|du|des|di|della|dei)',
    'helft\\s+van',
  ].join('|')})(?!\\p{L})`,
  'giu',
);
const HOW_NEAR = '(?:now|only|just|about|exactly|roughly|nearly|almost|still|worth|down|up)';
/** What stands before a share that is said of the thing: "it is now a third of the rent", "it fell to half of that". */
const IS_SAID =
  /(?<!\p{L})(?:(?:is|are|was|were|be|becomes?|became|earns?|pays?|costs?|gets?|ist|sind|war|waren|beträgt|verdiene|bekomme|zahl\p{L}*|kostet|es|son|est|sont|è|sono)(?:\s+(?:now|only|just|about|exactly|roughly|nearly|almost|still|worth|jetzt|nur|noch|etwa|ahora|maintenant|adesso))*|to|by|auf|um)\s+(?:(?:the|die|la|le|un|une|de)\s+)?$/iu;

/** A text without a value, whatever its case there: "Half price is what members pay" holds the value "half price". */
export function beside(text: string, value: string): string {
  const place = placeIn(text, value);
  return place === null ? text : `${text.slice(0, place.start)} ${text.slice(place.end)}`;
}

/**
 * Whether a value is said of a share of the thing only: "half of my salary is €1500", "a third of the members pay half
 * price". A share that is said of the thing itself is no such word: "my salary is now half of my old one, at €1500".
 */
export function isOfShare(text: string, value: string): boolean {
  const rest = beside(text, value);
  return [...rest.matchAll(SHARE_OF)].some((m) => !IS_SAID.test(rest.slice(0, m.index)));
}

const IS_NOW = new RegExp(`(?<!\\p{L})(?:is|are|earns?)(?:\\s+${HOW_NEAR})*\\s+$`, 'iu');
const OF_THE =
  /^((?:half|(?:an?|one|two|three|four)[\s-](?:third|quarter|fifth|tenth)s?|\d+(?:[.,]\d+)?\s?(?:%|percent)))\s+of\s+the(?!\p{L})/iu;
/**
 * A clause about money without the "of the" of a share that is the value itself: "my salary is now half of the old one".
 * Only where the clause names its kind before it: "the rent is now half of the salary" says nothing new of the salary.
 */
export function besideMeasure(clause: string, value: string, kind: Predicate | undefined): string {
  const start = placeIn(clause, value)?.start ?? 0;
  const [before, after] = [clause.slice(0, start), clause.slice(start)];
  const names = [kind?.slug ?? '', ...(kind?.same ?? [])]
    .flatMap((w) => w.split(/[ _]/))
    .filter((w) => w.length > 2);
  const isNamed = (plain(before).match(/\p{L}+/gu) ?? []).some((w) => w.length > 2 && isIn(names, w));
  return isNamed && IS_NOW.test(before) ? `${before}${after.replace(OF_THE, '$1')}` : clause;
}
