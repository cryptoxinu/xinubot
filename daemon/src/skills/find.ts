import { MEANINGS, STOP, WEAK } from './words.ts';
import type { About } from './types.ts';

export interface Findable {
  name: string;
  about: About;
}
export interface Finding {
  name: string;
  /** The owner wrote its name. Otherwise it only seems to be meant. */
  named: boolean;
}

/** More than two would say no more than the index does. */
const MOST = 2;

/** What a word of a skill counts, by where it stands. */
const WEIGHT = { name: 1, title: 1, when: 0.9, description: 0.8, site: 0.8, body: 0.35 } as const;
/** What another word counts beside the same one. */
const SIMILAR = { meaning: 0.8, spelling: 0.75 } as const;
const COMMON = 0.25;
/** What a word asks for that no skill and no list knows, as the name of a town: it is a part of most requests. */
const UNKNOWN = 0.4;
/** Below the first, nothing is said. A second skill is named only when it is nearly as good as the first. */
const ENOUGH = 0.6;
const NEARLY = 0.85;

/** Letters without marks, in small. An apostrophe parts no word. */
export const plain = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[\p{M}'’]/gu, '')
    .toLowerCase();
const rawWords = (text: string): string[] => plain(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** Without the usual endings of English. Two words are held against each other in this form only. */
export function stem(word: string): string {
  if (word.length <= 3 || /\d/.test(word)) return word;
  let w = word;
  if (w.endsWith('ies') && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (/(?:ss|x|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (/[^su]s$/.test(w)) w = w.slice(0, -1);
  const cut = /^(.*[aeiouy].*?)(?:ing|ed)$/.exec(w)?.[1];
  if (cut !== undefined && cut.length > 2) w = cut.replace(/([^aeiouls])\1$/, '$1');
  return w.length > 4 ? w.replace(/e$/, '') : w;
}

const stops = new Set([...STOP].map((w) => plain(w)));
const weak = new Set(WEAK.map(stem));
const meanings = new Map<string, number>(
  MEANINGS.flatMap((line, n) => line.map((w) => [stem(plain(w).replaceAll('-', '')), n] as const)),
);

/** How many letters may be wrong: none in a short word, where another word is only one letter away. */
const slips = (length: number): number => (length < 5 ? 0 : length < 8 ? 1 : 2);
/** Whether one word can be the other with a slip: a letter too many, missing, wrong, or two in the wrong order. */
export function isMisspelt(a: string, b: string): boolean {
  const most = slips(Math.max(a.length, b.length));
  if (most === 0 || Math.abs(a.length - b.length) > most) return false;
  // Nobody misses the first letter often, and most words that are near each other differ there.
  if (a[0] !== b[0]) return false;
  let [before, last]: [number[], number[]] = [[], Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let n = Math.min((last[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (last[j - 1] ?? 0) + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        n = Math.min(n, (before[j - 2] ?? 0) + 1);
      row.push(n);
    }
    [before, last] = [last, row];
  }
  return (last[b.length] ?? 0) <= most;
}

interface Word {
  stem: string;
  /** More than one for a misspelt word that can be several. */
  meanings: readonly number[];
}
const meaningOf = (stemmed: string): number[] => {
  const n = meanings.get(stemmed);
  return n === undefined ? [] : [n];
};
/** The words that say something, and pairs of neighbours that are one word elsewhere: "sign in", "in box". */
function wordsIn(text: string): Word[] {
  const raw = rawWords(text);
  const found: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const [a = '', b = ''] = [raw[i], raw[i + 1]];
    const joined = stem(a + b);
    if (b !== '' && a.length + b.length > 4 && meanings.has(joined)) {
      found.push(joined);
      if (stops.has(b)) i++;
      continue;
    }
    if (!stops.has(a) && (a.length > 1 || !/[a-z]/.test(a))) found.push(stem(a));
  }
  return [...new Set(found)].map((s) => ({ stem: s, meanings: meaningOf(s) }));
}

interface Known {
  name: string;
  words: Map<string, number>;
  meanings: Map<number, number>;
  when: string[];
  notFor: string[];
}
const known = new WeakMap<About, Known>();
function knownOf({ name, about }: Findable): Known {
  const there = known.get(about);
  if (there?.name === name) return there;
  const made: Known = { name, words: new Map(), meanings: new Map(), when: about.when, notFor: about.notFor };
  const take = (text: string, weight: number): void => {
    for (const w of wordsIn(text)) {
      made.words.set(w.stem, Math.max(made.words.get(w.stem) ?? 0, weight));
      for (const m of w.meanings) made.meanings.set(m, Math.max(made.meanings.get(m) ?? 0, weight));
    }
  };
  take(name.replaceAll('-', ' '), WEIGHT.name);
  take(about.title, WEIGHT.title);
  for (const text of about.when) take(text, WEIGHT.when);
  take(about.description, WEIGHT.description);
  // A site that the steps name is as good as the name of the skill: "check roomfinder".
  for (const [, site = ''] of about.body.matchAll(/\b(?:www\.)?([\p{L}\d-]{4,})\.[a-z]{2,}\b/giu))
    take(site, WEIGHT.site);
  take(about.body, WEIGHT.body);
  known.set(about, made);
  return made;
}

/** What one word of the owner finds in a skill, from 0 to 1. */
function matchOf(w: Word, k: Known): number {
  const same = k.words.get(w.stem) ?? 0;
  let best = Math.max(same, ...w.meanings.map((m) => (k.meanings.get(m) ?? 0) * SIMILAR.meaning));
  if (best > 0 || w.meanings.length > 0) return best;
  for (const [stemOf, weight] of k.words)
    if (weight * SIMILAR.spelling > best && isMisspelt(w.stem, stemOf)) best = weight * SIMILAR.spelling;
  return best;
}

/** A misspelt word of the lists is that word, so "resturant" finds what "dinner" does. */
const repaired = (w: Word): Word => {
  if (w.meanings.length > 0 || weak.has(w.stem)) return w;
  const near = [...meanings].filter(([s]) => isMisspelt(w.stem, s)).map(([, n]) => n);
  return near.length === 0 ? w : { ...w, meanings: [...new Set(near)] };
};

const alike = (a: string, b: string): number => {
  const [x, y] = [a, b].map((s) => new Set(wordsIn(s).map((w) => w.meanings[0] ?? w.stem)));
  if (x === undefined || y === undefined || x.size === 0 || y.size === 0) return 0;
  return [...x].filter((w) => y.has(w)).length / new Set([...x, ...y]).size;
};

/**
 * Which skills the words of the owner ask for. It is made of plain rules, costs no request and says nothing when it is
 * not sure: what it names is a hint for the model, which reads the words itself.
 */
export function findSkills(said: string, skills: readonly Findable[]): Finding[] {
  const text = said.slice(0, 4_000);
  const spelt = plain(text);
  const named = skills.filter(({ name }) => {
    // One plain word is a name only behind a slash: "digest" is also a word.
    const form = name.includes('-') ? `/?${name}` : `/${name}`;
    return new RegExp(`(?:^|[\\s"'(,;:])${form}(?=$|[\\s"'),.;:!?])`).test(spelt);
  });
  if (named.length > 0) return named.slice(0, MOST).map(({ name }) => ({ name, named: true }));

  const words = wordsIn(text).map(repaired);
  const all = skills.map(knownOf);
  /** A word that many skills have tells them apart badly. */
  const rare = (matches: number[]): number => {
    const n = matches.filter((m) => m >= 0.5).length;
    return n <= 1 ? 1 : Math.max(0.3, 1 - Math.log(n) / Math.log(all.length + 1));
  };
  const scores = all.map(() => 0);
  let asked = 0;
  const counted = new Set<number | string>();
  for (const w of words) {
    const one = w.meanings[0] ?? w.stem;
    if (counted.has(one)) continue;
    counted.add(one);
    const matches = all.map((k) => matchOf(w, k));
    const worth = weak.has(w.stem) ? COMMON : 1;
    asked += w.meanings.length > 0 || matches.some((m) => m > 0) ? worth : worth === 1 ? UNKNOWN : 0;
    const share = worth * rare(matches);
    for (const [i, m] of matches.entries()) scores[i] = (scores[i] ?? 0) + m * share;
  }
  // Of a long sentence only some words are the task, so what is asked grows slower than its length.
  const need = Math.max(1, Math.sqrt(asked));
  const found = all
    .map((k, i) => ({ k, score: (scores[i] ?? 0) / need }))
    .filter(({ k, score }) => score >= ENOUGH && !isNotFor(text, k))
    .sort((a, b) => b.score - a.score || (a.k.name < b.k.name ? -1 : 1));
  const best = found[0]?.score ?? 0;
  return found
    .filter((f) => f.score >= best * NEARLY)
    .slice(0, MOST)
    .map(({ k }) => ({ name: k.name, named: false }));
}

/** The owner has said of nearly these words that the skill was not meant. */
function isNotFor(text: string, k: Known): boolean {
  const against = Math.max(0, ...k.notFor.map((x) => alike(text, x)));
  return against >= 0.5 && against > Math.max(0, ...k.when.map((x) => alike(text, x)));
}
