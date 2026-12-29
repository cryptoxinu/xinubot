import { aboutOf, isAlike } from '../skills/learn/corrections.ts';
import type { Known } from './known.ts';
import type { Wanted } from './signs.ts';
import { type Key, type Said, type Way, type WayArea, areaOf, keyText } from './types.ts';
import type { NameOf } from './words.ts';

/** At most so many ways reach a run. */
const MOST = 6;
const word = (inside: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${inside})(?![\\p{L}\\p{N}])`, 'iu');
/** Of which areas a task speaks. The words of the owner are read by code, and one word too many costs a line. */
const TOUCHES: Readonly<Record<Exclude<WayArea, 'asking'>, RegExp>> = {
  scheduling: word(
    'meet(?:s|ing|ings)?|calls?|calendar|(?:re)?schedul\\w+|appointments?|events?|invit\\w+|slots?|free time|lunch|dinner|book(?:s|ing)?|move it|when (?:can|should|could)',
  ),
  spending: word(
    'buy|bought|order(?:s|ing)?|book(?:s|ing)?|prices?|costs?|cheap\\w*|expensive|pay\\w*|spend\\w*|tickets?|flights?|hotels?|trains?|offers?|subscri\\w+|budget',
  ),
  priorities: word(
    'mails?|e-?mails?|inbox|messages?|repl(?:y|ies)|answers?|respond|follow[- ]?ups?|urgent|important|first|priorit\\w+|triage|today|wait(?:s|ing)?',
  ),
  tone: word('writ(?:e|ing)|wrote|drafts?|repl(?:y|ies)|answers?|mails?|e-?mails?|messages?|text|note to'),
};
/** Of what an operation has to do with: its habit comes up only there. */
const DEALS: Readonly<Record<string, RegExp>> = {
  calendar: TOUCHES.scheduling,
  mail: TOUCHES.priorities,
  files: word('files?|folders?|documents?|downloads|desktop|sort|clean up|rename|delete'),
  shell: word('commands?|terminal|scripts?|run|install'),
  browser: word('sites?|websites?|browser|pages?|online|forms?|sign up|log ?in'),
  errand: word('forms?|apply|application|register|sign up'),
  bot_admin: word('bots?'),
  schedule: word('every|daily|weekly|each (?:day|week|morning)|remind\\w*|regular\\w*'),
};

export const areasIn = (words: string): WayArea[] => [
  ...(Object.keys(TOUCHES) as (keyof typeof TOUCHES)[]).filter((a) => TOUCHES[a].test(words)),
  'asking',
];
/** What the acts can say to a run with these words. What only a named person can be told of needs one. */
export function wantedFor(words: string, hasNamed: boolean): Wanted {
  const tools = Object.keys(DEALS).filter((tool) => DEALS[tool]?.test(words));
  const touched = areasIn(words).filter((a) => a !== 'asking' && (a !== 'priorities' || hasNamed));
  return { areas: tools.length > 0 ? [...touched, 'asking'] : touched, tools };
}
/** They ask why something was done as it was. */
const WHY = word(
  "why (?:did|do|are|have|were|would|didn't|don't) you|why (?:this|that|not|so)|how come|what made you|on what basis",
);
export const asksWhy = (words: string): boolean => words.length <= 300 && WHY.test(words);

/** They speak of what others want of them, and not of what they want themselves. */
const INVITED = word('invit\\w+|accept\\w*|declin\\w*|respond\\w*|requests?|who wants|wants to meet');
/** They have somebody written to. */
const TO_WRITE = word('repl(?:y|ies)|answers?|respond|writ(?:e|ing)|drafts?|send|tell');
/**
 * What would only hold back the very thing that they ask for here: that they said no to a bot that wanted to do it by
 * itself, that they turned somebody down whom they want to meet now, or left somebody waiting whom they write to now.
 */
function isAgainst({ key, side }: Way, words: string): boolean {
  if (side !== 'no') return false;
  if (key.name === 'do') return true;
  if (key.name === 'meets') return !INVITED.test(words);
  return key.name === 'left' && TO_WRITE.test(words);
}

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whether a text names somebody: by the whole name, or by the first one. */
export function isNamed(words: string, name: string): boolean {
  const whole = name.trim();
  const [first = ''] = whole.split(/\s+/);
  const all = words.toLowerCase();
  // An address book has a thousand names, and a pattern for each of them takes its time.
  return [whole, first].some(
    (n) => [...n].length >= 3 && all.includes(n.toLowerCase()) && word(escaped(n)).test(words),
  );
}

export type Item = { way: Way } | { said: Said };
export const keyOf = (i: Item): Key => ('way' in i ? i.way.key : i.said.key);
const sureness = (i: Item): number => ('said' in i ? 2 : i.way.sure === 'sure' ? 1 : 0);

/** Those that matter for these words: of an area that they touch, and of a person only when they name them (R-696). */
export function chosen(words: string, { ways, said, removed }: Known, nameOf: NameOf): Item[] {
  const areas = new Set(areasIn(words));
  const matters = (key: Key): boolean => {
    if (key.person !== undefined) {
      const name = nameOf(key.person);
      return name !== null && isNamed(words, name) && areas.has(areaOf(key));
    }
    if (key.name === 'do') return DEALS[(key.part ?? '').split('.')[0] ?? '']?.test(words) === true;
    // What only a suggestion or a takeover needs has its place on the page.
    if (key.name === 'each' || key.name === 'suggest' || key.name === 'takes') return false;
    return areas.has(areaOf(key));
  };
  const items: Item[] = [
    ...said.map((s) => ({ said: s })),
    ...ways.filter((w) => !removed.has(keyText(w.key)) && !isAgainst(w, words)).map((w) => ({ way: w })),
  ];
  return items
    .filter((i) => matters(keyOf(i)))
    .map((i, n) => ({ i, n }))
    .toSorted(
      (a, b) =>
        Number(keyOf(b.i).person !== undefined) - Number(keyOf(a.i).person !== undefined) ||
        sureness(b.i) - sureness(a.i) ||
        a.n - b.n,
    )
    .slice(0, MOST)
    .map(({ i }) => i);
}

const SAME = 0.6;
/** Whether two questions have the very same words that matter. */
export const isTheSame = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && a.isSubsetOf(b);
/** Whether two questions ask the same: most of what they are about is in both. */
export function isSameQuestion(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared > 0 && shared / (a.size + b.size - shared) >= SAME;
}
export { aboutOf, isAlike };
