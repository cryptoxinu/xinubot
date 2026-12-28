import { aboutOf, isAlike } from '../skills/learn/corrections.ts';
import type { Known } from './known.ts';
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
/** They ask why something was done as it was. */
const WHY = word(
  "why (?:did|do|are|have|were|would|didn't|don't) you|why (?:this|that|not|so)|how come|what made you|on what basis",
);
export const asksWhy = (words: string): boolean => words.length <= 300 && WHY.test(words);

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whether a text names somebody: by the whole name, or by the first one. */
export function isNamed(words: string, name: string): boolean {
  const whole = name.trim();
  const [first = ''] = whole.split(/\s+/);
  return [whole, first].some((n) => [...n].length >= 3 && word(escaped(n)).test(words));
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
    ...ways.filter((w) => !removed.has(keyText(w.key))).map((w) => ({ way: w })),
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
/** Whether two questions ask the same: most of what they are about is in both. */
export function isSameQuestion(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared > 0 && shared / (a.size + b.size - shared) >= SAME;
}
export { aboutOf, isAlike };
