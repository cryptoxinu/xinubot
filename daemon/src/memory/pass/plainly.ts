import { amountsAt, withoutWhen } from '../predicates.ts';
import { plain } from '../tombstones.ts';
import { clausesOf } from './own-words.ts';
import type { Place } from './phrases.ts';

/*
 * What code can show of a sentence of the owner about their own health. Every word that is not known here makes the sentence
 * one that is not plain, and then no row ends by it: the lists say what is plain, and never what is dangerous.
 */

const any = (...of: readonly string[]): string => `(?:${of.join('|')})`;
const whole = (of: string, flags = 'gu'): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])${of}(?![\\p{L}\\p{N}])`, flags);
const set = (words: string): ReadonlySet<string> => new Set(words.split(/\s+/));

const WEEKDAY = any(...['mon', 'tues', 'wednes', 'thurs', 'fri', 'satur', 'sun'].map((d) => `${d}day`));
const MONTH = any(
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october'],
  ...['november', 'december'],
);
const DATE = `(?:the\\s+)?(?:(?:early|late|last|this|\\d{1,2}(?:st|nd|rd|th)?(?:\\s+of)?)\\s+)*${any(WEEKDAY, MONTH, 'yesterday', 'today', 'morning', 'week', 'month', 'year', 'spring', 'summer', 'autumn', 'winter', 'new year', 'christmas', '\\d{4}')}(?:\\s+\\d{1,2}(?:st|nd|rd|th)?)?(?:,?\\s+\\d{4})?`;
/** Since when: a day that is over, or this one. */
const SINCE = whole(
  any(
    `since\\s+${DATE}`,
    '(?:as of|from|starting)\\s+(?:today|now)(?:\\s+on)?',
    `last\\s+${any('week', 'month', 'year', 'night', 'spring', 'summer', 'autumn', 'winter', WEEKDAY, MONTH)}`,
    '(?:a|one|two|three|four|five|six|\\d+|a few|some)\\s+(?:day|week|month|year)s?\\s+ago',
    'yesterday',
    'recently',
    'already',
  ),
);
/** The day of something that was done: "raised it on Monday". Beside "is" the same words may be a rule for each Monday. */
const DONE_ON = whole(`(?:on|in|this)\\s+(?:the\\s+)?${DATE}`);

const WHO = any(
  `(?:(?:my|the|our)\\s+)?${any('doctor', 'dr', 'gp', 'physician', 'specialist', 'cardiologist', 'neurologist', 'psychiatrist', 'consultant', 'clinic', 'hospital', 'nurse', 'pharmacist')}`,
  ...['i', 'we', 'they', 'he', 'she'],
);
const HAS = `(?:(?:has|have|was|were|is|are|got|been|just|now|recently|already|finally)\\s+)*`;
const CHANGED = any(
  ...[
    'raised',
    'increased',
    'upped',
    'doubled',
    'tripled',
    'lowered',
    'reduced',
    'decreased',
    'cut',
    'halved',
  ],
  ...['changed', 'adjusted', 'switched', 'moved', 'put', 'bumped', 'brought'],
);
const CHANGE = whole(
  any(
    `(?:${WHO}\\s+)?${HAS}${CHANGED}(?:\\s+(?:me|it|up|down|back|over))*`,
    '(?:(?:has|have)\\s+)?(?:gone|went)\\s+(?:up|down|back)',
  ),
);
const ENDS: readonly RegExp[] = [
  whole(
    `(?:${WHO}\\s+)?${HAS}(?:stopped|quit|ended|discontinued|finished|dropped)(?:\\s+(?:me|it|taking|using|having|getting|with))*`,
  ),
  whole(`(?:${WHO}\\s+)?${HAS}(?:took|taken)\\s+(?:(?:me|it)\\s+)?off`),
  whole('(?:do\\s+|am\\s+|is\\s+|are\\s+)?no longer'),
  whole('(?:do\\s+|am\\s+|is\\s+|are\\s+|have\\s+)?not(?=\\s.*(?<!\\p{L})any ?more(?!\\p{L}))'),
  whole('do\\s+not(?=\\s+(?:take|have|get|use)(?!\\p{L}))(?!.*(?<!\\p{L})any ?more(?!\\p{L}))'),
  whole('am\\s+not(?=\\s+(?:on|taking|allergic)(?!\\p{L}))(?!.*(?<!\\p{L})any ?more(?!\\p{L}))'),
  whole('(?:have\\s+)?(?:came|come|am|is|are)\\s+off'),
  whole('(?:is|are|am)\\s+(?:now\\s+)?(?:over|done|gone|finished|history|cured|healed)(?:\\s+with)?'),
  whole('(?:has\\s+|have\\s+)?(?:gone|went)\\s+away'),
  whole('(?:have\\s+|has\\s+)?(?:outgrown|outgrew)'),
  whole('(?:has\\s+|have\\s+)?(?:been\\s+|was\\s+|were\\s+)?ruled out'),
];
/** It comes beside what is known, and changes nothing of that. */
const ADDS = whole(
  any(
    'also',
    'another',
    'additional',
    'additionally',
    'extra',
    'too',
    'as well',
    'in addition',
    'besides',
    'on top',
  ),
);

/** What may open a sentence and is no part of what it says. */
const OPENS = new RegExp(
  `^(?:[^\\p{L}\\p{N}]*${any(
    ...[
      'hi',
      'hey',
      'hello',
      'ok',
      'okay',
      'yes',
      'so',
      'well',
      'actually',
      'and',
      'but',
      'fyi',
      'btw',
      'by the way',
    ],
    ...['update', 'change', 'set', 'correction', 'just so you know', 'for the record'],
    '(?:(?:can|could|would|will) you\\s+)?(?:please\\s+)?(?:just\\s+)?(?:note|remember|save|write down|keep in mind)(?:\\s+down)?(?:\\s+that)?',
  )}(?![\\p{L}\\p{N}]))+`,
  'u',
);
const SAID = set(
  `i my is it that this the a an of on to at am now currently just only still dose doses dosage dosis strength new current
   right correct tablet tablets pill pills capsule capsules medicine medication meds prescription instead one holds and`,
);
const OF_ALLERGY = set(
  'have get got am allergic allergy allergies intolerant react reaction suffer from diagnosed with illness condition',
);
const OVER = set(
  `i my is it its them they these those that this the a an of on to am are now longer take taking any more anymore finally
   completely entirely altogether and or from with been dose tablet tablets pill pills medicine medication meds`,
);
const LISTS = set('and or the my both');
const POINTS = whole(
  any(
    'it',
    'that',
    'this',
    'them',
    'these',
    'those',
    'dose',
    'dosage',
    'medicine',
    'medication',
    'meds',
    'pills?',
    'tablets?',
  ),
);

const REASON = /^[^\p{L}\p{N}]*(?:because|as|since)(?!\p{L})/u;
const JOINED = /^[^\p{L}\p{N}]*(?:and|but|so)(?!\p{L})/u;
/** In a clause beside it that is about something else, these words may take back or limit what was said. */
const LIMITS =
  /(?<!\p{L})(?:if|unless|until|till|for|while|when|whenever|during|maybe|perhaps|probably|possibly|might|may|could|would|should|says?|said|told|heard|read|think|thought|guess|believe|wants?|again|restarted|resumed|kidding|joking|not|no|never|only)(?!\p{L})/u;

/** A reason may say more: "because 5 mg was not enough for me". */
const LIMITS_ALL =
  /(?<!\p{L})(?:if|unless|until|till|while|during|maybe|perhaps|probably|possibly)(?!\p{L})/u;

const ASKS = new RegExp(
  '^[^\\p{L}\\p{N}]*(?:(?:is|are|am|was|were|do|does|did|can|could|would|should|will|may|might|shall|must|have|has|had)(?:\\s+not)?' +
    '\\s+(?:i|my|the|it|its|you|we|they|he|she|this|that|there|\\d+)|(?:what|why|how|which|who|where)\\s+(?:is|are|was|were|do|does|did|can|could|should|would|will|much|many|dose|about|if|happens))(?![\\p{L}\\p{N}])',
  'u',
);
const WISHED = whole(
  any(
    ...[
      'wants?',
      'wanted',
      'would',
      'could',
      'might',
      'should',
      'ought',
      'maybe',
      'perhaps',
      'possibly',
      'let us',
    ],
    ...[
      'plans?',
      'planning',
      'considers?',
      'considering',
      'considered',
      'thinking (?:of|about)',
      'thinks? about',
    ],
    ...['hopes?', 'hoping', 'wish', 'wishes', 'suggests?', 'recommends?', 'proposes?'],
    '(?<!the )(?:planned|suggested|recommended|proposed)',
    'may(?=\\s+(?:be|have|take|need|go|raise|increase|lower|reduce|change|start|stop|also)(?!\\p{L}))',
  ),
  'u',
);
const TO_COME = whole(any('will', 'shall', 'going to', 'about to', 'tomorrow', 'next'), 'u');

/** Small letters, and short forms as the words that they stand for. */
const written = (text: string): string =>
  text
    .replace(/[’`]/gu, "'")
    .toLowerCase()
    .replace(/(?<!\p{L})dont(?!\p{L})/gu, "don't")
    .replace(/(?<=\p{L})n't(?!\p{L})/gu, ' not')
    .replace(/(?<=(?<!\p{L})i)'?m(?!\p{L})/gu, ' am')
    .replace(/'ve(?!\p{L})/gu, ' have')
    .replace(/'ll(?!\p{L})/gu, ' will')
    .replace(/'d(?!\p{L})/gu, ' would')
    .replace(/'(?:s|re)(?!\p{L})/gu, ' ')
    .replace(/(?<!\p{L})(?:have|has) been (?=(?:taking|on)(?!\p{L}))/gu, ' ');

/** A text without its amounts, in which "vitamin B 12" is the "vitamin b12" of others. */
export const bared = (text: string): string =>
  plain(
    amountsAt(text)
      .reduceRight((left, { start, end }) => `${left.slice(0, start)} ${left.slice(end)}`, text)
      .replace(/['’]\p{L}{1,2}(?!\p{L})/gu, ' '),
  ).replace(/(?<![\p{L}\p{N}])(\p{L}) (\d{1,2})(?![\p{L}\p{N}])/gu, '$1$2');

const wordsIn = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? [];

/** What a sentence is: a question, something that is only wished, planned or proposed, or a statement. */
export function moodOf({ text, own }: Sentence, isEnd: boolean): 'asks' | 'wishes' | 'to_come' | 'says' {
  if (isAsked(text, own)) return 'asks';
  const said = written(own === null || isEnd ? text : text.slice(own.start, own.end));
  return WISHED.test(said) ? 'wishes' : TO_COME.test(said) ? 'to_come' : 'says';
}
/** "I take 10 mg now, is that too much?" says it all the same: only another part of it asks. */
function isAsked(text: string, own: Place | null): boolean {
  const all = written(text);
  const opened = OPENS.exec(all)?.[0] ?? '';
  // "Can you note that I take 10 mg?" asks for nothing but that.
  const isRequest = /(?<!\p{L})you(?!\p{L})/u.test(opened);
  if (!ASKS.test(all.slice(opened.length)) && (isRequest || !/[?？]/u.test(all))) return false;
  const asking = clausesOf(text).filter((c) =>
    ASKS.test(written(text.slice(c.start, c.end)).replace(OPENS, ' ').replace(JOINED, ' ')),
  );
  return own === null || asking.length === 0 || asking.some((c) => isOver(c, own));
}
/** Whether it says that something comes beside what is known. */
export const isAdded = (clause: string): boolean => written(clause).search(ADDS) >= 0;
/** Whether words point at something that they do not name: "it", "the dose". */
export const isPointing = (clause: string): boolean => written(clause).search(POINTS) >= 0;
/** Whether a text says nothing beside the small words of such a sentence. */
export const isFiller = (text: string): boolean =>
  wordsIn(written(text).replace(OPENS, ' ')).every((w) => SAID.has(w) || OVER.has(w));

/** "From 5 mg to 10 mg", "10 mg instead of 5 mg": without what was. */
function withoutOld(text: string): string {
  let left = text.replace(/(?<!\p{L})from\s+\d+(?:[.,]\d+)*\s+(?=to(?!\p{L}))/gu, ' ');
  for (const { start, end } of amountsAt(left).reverse()) {
    const before = /(?<!\p{L})(?:from|instead of|rather than|not)\s+(?:the\s+)?$/u.exec(left.slice(0, start));
    if (before !== null) left = `${left.slice(0, before.index)} ${left.slice(end)}`;
  }
  return left;
}
/** The amounts that a clause gives as what is so now. */
export const givenIn = (clause: string): string[] =>
  amountsAt(withoutOld(written(clause))).map((a) => a.text.replace(/\s+/g, ''));

const named = (names: readonly string[]): string => {
  const one = any(...names.map((n) => n.replace(/[^\p{L}\p{N}]/gu, '\\$&')));
  return `${one}(?:[\\s/+-]+${one}){${names.length - 1}}`;
};
/** "Instead of ramipril", "not nuts", "from ramipril to": the words name it as what is over. */
const inPlaceOf = (names: readonly string[]): RegExp =>
  whole(
    `(?:instead of|in place of|rather than|replac(?:es|ed|ing)|no longer|not|from)\\s+(?:the\\s+|my\\s+)?${named(names)}`,
  );
export const isReplaced = (sentence: string, names: readonly string[]): boolean =>
  names.length > 0 && bared(written(sentence)).search(inPlaceOf(names)) >= 0;

export interface Sentence {
  text: string;
  /** Where the thing itself is said in it. */
  own: Place | null;
  /** Where other things stand that were read in it. */
  others: readonly Place[];
}
interface Of {
  /** The name of what is meant; none where the words only point at it. */
  names: readonly string[];
  /** The names of what is known and told in the sentence too. */
  known: readonly (readonly string[])[];
  isDose: boolean;
}
const isOver = (a: Place, b: Place): boolean => a.start < b.end && b.start < a.end;
const I_TAKE = /(?<!\p{L})i\s+(?:(?:am|now|currently|just|only|still|already)\s+)*(?:take|taking)(?!\p{L})/gu;
/** "It is stopped on Friday" can be a day to come, and "I stopped it on Friday" is none. */
const isStanding = (clause: string): boolean => /(?<!\p{L})(?:is|are|am)(?!\p{L})/u.test(clause);
/** What is left of words about a dose or something new when everything is gone that code knows the meaning of. */
function newsLeft(clause: string, { known }: Pick<Of, 'known'>): string {
  let text = withoutOld(clause.replace(OPENS, ' ')).replace(ADDS, ' ');
  text = text.replace(SINCE, ' ');
  const changed = text.replace(CHANGE, ' ');
  if (changed !== text) text = isStanding(clause) ? changed : changed.replace(DONE_ON, ' ');
  text = text.replace(I_TAKE, ' ');
  text = bared(withoutWhen(text));
  for (const k of known) if (k.length > 0) text = text.replace(inPlaceOf(k), ' ');
  return text;
}
/** The same of words by which something is over, and how often they say so. */
function overLeft(clause: string): { text: string; times: number } {
  let text = clause.replace(OPENS, ' ').replace(ADDS, ' ');
  let times = 0;
  for (const end of ENDS)
    text = text.replace(end, () => {
      times++;
      return ' ';
    });
  text = text.replace(SINCE, ' ');
  return { text: bared(isStanding(clause) ? text : text.replace(DONE_ON, ' ')), times };
}

/**
 * Whether a sentence says nothing but that this has the given dose now, or that it takes the place of another: each word
 * of it is one that code knows. What stands beside it about something else may say what it likes, as long as it limits
 * nothing.
 */
export function saysNews({ text, own, others }: Sentence, of: Of): boolean {
  if (own === null) return false;
  return clausesOf(text).every((place) => {
    const clause = written(text.slice(place.start, place.end));
    return (
      isNews(clause, of) || (!isOver(place, own) && (isAside(clause, place, others) || isEnd(clause, of)))
    );
  });
}
/** Whether a sentence says nothing but that this is over, in which words, and which amounts they name. */
export function saysOver(
  { text, others }: Sentence,
  of: Of,
): { isPlain: boolean; amounts: string[]; says: string } {
  const clauses = clausesOf(text).map((place) => {
    const words = written(text.slice(place.start, place.end));
    return { place, text: words, times: overLeft(words).times };
  });
  const names = new Set([...of.names, ...of.known.flat()]);
  // "I stopped metformin and ramipril": a part of the list that says nothing else.
  const isListed = (words: string): boolean =>
    wordsIn(bared(words)).every((w) => names.has(w) || LISTS.has(w));
  const own = clauses.filter((c) => c.times > 0 || isListed(c.text));
  const isBeside = (c: (typeof clauses)[number]): boolean =>
    isAside(c.text, c.place, others) ||
    isNews(c.text, of) ||
    // "I stopped metformin, not ramipril"
    isListed(c.text.replace(/^[^\p{L}\p{N}]*(?:but\s+)?(?:not|just|only)(?!\p{L})/u, ' '));
  const says = own.map((c) => c.text).join(' ');
  return {
    isPlain:
      own.filter((c) => c.times > 0).length === 1 &&
      clauses.every((c) => (own.includes(c) ? isListed(c.text) || isEnd(c.text, of) : isBeside(c))),
    amounts: amountsAt(says).map((a) => a.text.replace(/\s+/g, '')),
    says,
  };
}
const isOf = (text: string, { names, known, isDose }: Of, all: ReadonlySet<string>): boolean => {
  const own = new Set([...names, ...(all === OVER ? known.flat() : [])]);
  return wordsIn(text).every((w) => own.has(w) || all.has(w) || (!isDose && OF_ALLERGY.has(w)));
};
const isNews = (clause: string, of: Of): boolean => isOf(newsLeft(clause, of), of, SAID);
const isEnd = (clause: string, of: Of): boolean => {
  const { text, times } = overLeft(clause);
  return times === 1 && isOf(text, of, OVER);
};
const isAside = (clause: string, place: Place, others: readonly Place[]): boolean =>
  REASON.test(clause)
    ? !LIMITS_ALL.test(clause)
    : (JOINED.test(clause) || others.some((o) => isOver(o, place))) && !LIMITS.test(clause);
