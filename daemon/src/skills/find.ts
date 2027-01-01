import { MEANINGS, SAME_WORD, STOP, SUBJECTS, WEAK } from './words.ts';
import type { About } from './types.ts';

export interface Findable {
  name: string;
  about: About;
  /** Of a skill with the words of a stranger: the line that the owner wrote for it, or nothing. */
  ownersLine?: string;
}
export interface Finding {
  name: string;
  /** The owner wrote its name. Otherwise it only seems to be meant. */
  named: boolean;
}

/** More than two would say no more than the index does. */
const MOST = 2;
/** So much of what the owner says, and of the steps of a skill, is read. */
const MAX_SAID = 4_000;
const MAX_STEPS = 8_000;

/** What a word of a skill counts, by where it stands. */
const WEIGHT = { name: 1, title: 1, when: 0.9, description: 0.8, site: 0.8, body: 0.5 } as const;
/** What another word counts beside the same one. */
const SIMILAR = { meaning: 0.8, spelling: 0.75, subject: 0.55 } as const;
/** An everyday word. */
const COMMON = 0.25;
/** What a word asks for that no skill and no list knows, as the name of a town: it is a part of most requests. */
const UNKNOWN = 0.4;
/** Below the first, nothing is said. A second skill is named only when it is nearly as good as the first. */
const ENOUGH = 0.55;
const NEARLY = 0.85;
/** From here on a word is held to be the same or of one meaning. */
const SURE = 0.6;

/**
 * The sites that the steps of a skill name. One is as good as the name of the skill: "check roomfinder". So a text that
 * names one more is one that is used at more times, and no other word of the steps is (rule 36).
 */
export const sitesIn = (body: string): string[] => [
  ...new Set(
    [
      ...body.slice(0, MAX_STEPS).matchAll(/(?<![\p{L}\d-])([\p{L}\d-]{4,63})\.[a-z]{2,24}(?![\p{L}\d])/giu),
    ].map(([, site = '']) => site.toLowerCase()),
  ),
];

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

/** A word without the endings that make a noun or a doer of it, so that "renewal" is "renew". */
const rootOf = (stemmed: string): string => {
  const cut = /^(.{4,}?)(?:ation|ator|at|ion|ment|er|or|al|ly|ance|ence|abl|iv|ful|y)$/.exec(stemmed)?.[1];
  return cut ?? stemmed;
};

/** A word of the lists as it is compared. */
const spelt = (w: string): string => stem(plain(w).replaceAll('-', ''));
const forms = new Map(
  SAME_WORD.flatMap(([first = '', ...more]) => more.map((w) => [spelt(w), spelt(first)])),
);
const formOf = (w: string): string => forms.get(w) ?? w;
const stops = new Set([...STOP].map((w) => plain(w)));
const weak = new Set(WEAK.map((w) => formOf(stem(w))));
const linesWith = (lines: readonly string[][]): ReadonlyMap<string, readonly number[]> => {
  const found = new Map<string, number[]>();
  for (const [n, line] of lines.entries())
    for (const w of new Set(line.map((x) => formOf(spelt(x))))) found.set(w, [...(found.get(w) ?? []), n]);
  return found;
};
const [meanings, subjects] = [linesWith(MEANINGS), linesWith(SUBJECTS)];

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
  root: string;
  /** The lines of the lists that it stands in; of several words when it is misspelt. */
  meanings: readonly number[];
  subjects: readonly number[];
}
const wordOf = (w: string): Word => ({
  ...{ stem: w, root: rootOf(w), meanings: meanings.get(w) ?? [], subjects: subjects.get(w) ?? [] },
});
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
    if (!stops.has(a) && (a.length > 1 || !/[a-z]/.test(a))) found.push(formOf(stem(a)));
  }
  return [...new Set(found)].map(wordOf);
}

/** Where the words of some sentences stand, each with what it counts there. */
class Words {
  readonly #same = new Map<string, number>();
  readonly #roots = new Map<string, number>();
  readonly #meanings = new Map<number, number>();
  readonly #subjects = new Map<number, number>();

  /** `steps`: the words of the steps count as they are; what they are near to says little of a skill. */
  take(text: string, weight: number, steps = false): void {
    const more = <K>(all: Map<K, number>, k: K): void => void all.set(k, Math.max(all.get(k) ?? 0, weight));
    for (const w of wordsIn(text)) {
      const isWeak = weak.has(w.stem);
      if (steps && isWeak) continue;
      more(this.#same, w.stem);
      if (isWeak) continue;
      more(this.#roots, w.root);
      if (steps) continue;
      for (const n of w.meanings) more(this.#meanings, n);
      for (const n of w.subjects) more(this.#subjects, n);
    }
  }
  /** What one word of the owner finds here, from 0 to 1. */
  match(w: Word): number {
    const same = this.#same.get(w.stem) ?? 0;
    if (weak.has(w.stem)) return same;
    const subject = Math.max(0, ...w.subjects.map((n) => (this.#subjects.get(n) ?? 0) * SIMILAR.subject));
    const best = Math.max(
      // A word of the steps that is also one of the subject is more than either.
      same >= WEIGHT.description ? same : 1 - (1 - same) * (1 - subject),
      (this.#roots.get(w.root) ?? 0) * SIMILAR.meaning,
      ...w.meanings.map((n) => (this.#meanings.get(n) ?? 0) * SIMILAR.meaning),
    );
    if (best > 0 || w.meanings.length > 0) return best;
    return Math.max(
      0,
      ...[...this.#same].map(([s, n]) => (isMisspelt(w.stem, s) ? n * SIMILAR.spelling : 0)),
    );
  }
}

/** How much of two sentences is the same, from 0 to 1. */
const alike = (a: readonly Word[], b: readonly Word[]): number => {
  const [x, y] = [a, b].map((all) => new Set(all.map((w) => w.meanings[0] ?? w.stem)));
  if (x === undefined || y === undefined || x.size === 0 || y.size === 0) return 0;
  return [...x].filter((w) => y.has(w)).length / new Set([...x, ...y]).size;
};
const nearest = (said: readonly Word[], to: readonly (readonly Word[])[]): number =>
  Math.max(0, ...to.map((x) => alike(said, x)));

interface Known {
  name: string;
  /** Each sentence for when it is meant, and for when it is not. */
  when: Word[][];
  against: Word[][];
  all: Words;
  /** The steps of one that a bot can change. They only part skills that are as good as each other by all the rest. */
  steps: Words;
  /** The subject itself: in "not when I only ask when a flight leaves", "flight" says nothing against. */
  called: Words;
  notFor: Words | null;
}
const known = new WeakMap<About, Known>();
function knownOf({ name, about }: Findable): Known {
  const there = known.get(about);
  if (there?.name === name) return there;
  const [all, steps, called, notFor] = [new Words(), new Words(), new Words(), new Words()];
  for (const text of [name.replaceAll('-', ' '), about.title]) {
    all.take(text, WEIGHT.name);
    called.take(text, WEIGHT.name);
  }
  for (const text of about.when) all.take(text, WEIGHT.when);
  all.take(about.description, WEIGHT.description);
  for (const site of sitesIn(about.body)) all.take(site, WEIGHT.site);
  const text = about.body.slice(0, MAX_STEPS);
  if (about.isFixed === true) all.take(text, WEIGHT.body, true);
  else steps.take(text, 1, true);
  for (const text of about.notFor) notFor.take(text, WEIGHT.when);
  const [when, against] = [about.when.map(wordsIn), about.notFor.map(wordsIn)];
  const made: Known = {
    ...{ name, when, against, all, steps, called },
    notFor: about.notFor.length === 0 ? null : notFor,
  };
  known.set(about, made);
  return made;
}

/** A misspelt word of the lists is that word, so "resturant" finds what "dinner" does. */
const repaired = (w: Word): Word => {
  if (w.meanings.length > 0 || w.subjects.length > 0 || weak.has(w.stem)) return w;
  const near = [...meanings].filter(([s]) => isMisspelt(w.stem, s)).flatMap(([, n]) => n);
  return near.length === 0 ? w : { ...w, meanings: [...new Set(near)] };
};

/** Asks how something is, and not that something be done. That needs so much more than a word of the same subject. */
const ASKED = 1.6;
const ASKS =
  /^\W*(?:(?:and|so|um|uh|er|hey|ok|okay|well)\W+)*(?:who|whos|when|whens|where|wheres|why|did|does|do (?:i|we|you)|is|are|was|were|has|had|which|how (?:is|are|was|were|much|many|long|old|far|big|heavy|do|did|does)|hows|what (?:is|are|was|were|did|does|time)|whats)\b/;

const USES = '(?:run|use|using|load|apply|launch|invoke)';
/**
 * Whether the owner names it as a skill: `/follow-up`, "the follow-up skill", "use follow-up for the offer", or its name
 * and nothing else. "My follow-up appointment" only has the same word in it. `said` is in the form of `plain`.
 */
function isNamed(said: string, name: string): boolean {
  const [open, close] = ['(?:^|[\\s"\'(,;:])', '(?=$|[\\s"\'),.;:!?])'];
  const spoken = name.replaceAll('-', '[- ]');
  const forms = [
    `${open}/${name}${close}`,
    `${open}["\`]?${spoken}["\`]? skill${close}`,
    `${open}skill (?:called |named )?["\`]?${name}["\`]?${close}`,
  ];
  // One plain word is a name only as one of these: "digest" is also a word.
  if (name.includes('-'))
    forms.push(
      `${open}${USES} (?:the |my |your )?["\`]?${name}["\`]?(?=$|["'),.;:!?]| (?:for|on|with|and|to|now|again|here|please)\\b)`,
      `^\\s*["\`]?${name}["\`]?(?: please)?[.!]?\\s*$`,
    );
  return forms.some((form) => new RegExp(form).test(said));
}

/** The short way to call one that ships: `/learn` and the address of a page. */
const CALLED: Readonly<Record<string, string>> = { learn: 'learn-from-a-page' };
const SHORT = /(?:^|\s)\/(learn)(?=$|[\s:,.])/;

/**
 * Which skills the words of the owner ask for. It is made of plain rules, costs no request and says nothing when it is
 * not sure: what it names is a hint for the model, which reads the words itself.
 * `near`: how near its meaning is, from whoever can tell (`similar.ts`). Null: the words alone count.
 */
export function findSkills(said: string, skills: readonly Findable[], near: Near | null = null): Finding[] {
  const text = said.slice(0, MAX_SAID);
  const words = plain(text);
  const named = skills.filter(({ name }) => isNamed(words, name));
  if (named.length > 0) return named.slice(0, MOST).map(({ name }) => ({ name, named: true }));
  // A skill of the owner that is called like that itself has gone before.
  const short = SHORT.exec(words)?.[1];
  const [called] = skills.filter(({ name }) => name === (short === undefined ? '' : CALLED[short]));
  if (called !== undefined) return [{ name: called.name, named: true }];

  const { scores, asks } = wordsOf(text, skills);
  const [first, ...second] = near === null ? [] : meant(scores, near, asks);
  // One whose meaning nobody knows, as that of a stranger's skill, is found by its words as before.
  const byWords = best(
    scores.map((s, i) => ((near?.skills[i] ?? null) === null ? s : 0)),
    skills,
    text,
  );
  return [...(first === undefined ? [] : [first]), ...byWords, ...second]
    .slice(0, MOST)
    .flatMap((i) => skills[i]?.name ?? [])
    .map((name) => ({ name, named: false }));
}

/** The names of those nearest to a message, the nearest first, whether or not one of them is meant. */
export function closest(
  said: string,
  skills: readonly Findable[],
  near: Near | null,
  most: number,
): string[] {
  const { scores } = wordsOf(said, skills);
  return skills
    .flatMap(({ name }, i) => {
      const [words, n] = [Math.min(MOST_WORDS, scores[i] ?? 0), near?.skills[i] ?? null];
      const isFar = n === null || n.to < (near?.everyday ?? 0);
      if (words < 0 || (words === 0 && isFar) || (n !== null && n.against >= n.to + AGAINST)) return [];
      return [{ name, sum: (n?.to ?? 0) + WORDS * words }];
    })
    .sort((a, b) => b.sum - a.sum || (a.name < b.name ? -1 : 1))
    .slice(0, most)
    .map(({ name }) => name);
}

/** Those with enough of the words, the best first. Of two that are as good, the one whose steps have more of them. */
function best(scores: readonly number[], skills: readonly Findable[], said: string): number[] {
  const nameOf = (i: number): string => skills[i]?.name ?? '';
  const words = wordsIn(said);
  const inSteps = (s: Findable | undefined): number =>
    s === undefined
      ? 0
      : words.reduce((all, w) => all + (weak.has(w.stem) ? 0 : knownOf(s).steps.match(w)), 0);
  const found = scores
    .map((score, i) => ({ score, i }))
    .filter(({ score }) => score >= ENOUGH)
    .map((f) => ({ ...f, steps: inSteps(skills[f.i]) }))
    .sort((a, b) => b.score - a.score || b.steps - a.steps || (nameOf(a.i) < nameOf(b.i) ? -1 : 1));
  const top = found[0]?.score ?? 0;
  return found.filter((f) => f.score >= top * NEARLY).map((f) => f.i);
}

/** How near a message is in meaning, each from 0 to 1. */
export interface Near {
  /** For each skill; null for one of which it is not known. */
  skills: readonly (Nearness | null)[];
  /** To the everyday sentences that are nearest to it. */
  everyday: number;
}
export interface Nearness {
  to: number;
  /** To what the skill is not for. */
  against: number;
}

/**
 * What the signals below count together; from 0 on a skill is named. The right skill is nearly always the nearest one, so
 * the question is only whether any is meant. Fitted to the model that ships by logistic regression on the sentences of
 * `daemon/test/fixtures/skills` that are for tuning (R-574). Another model needs others: `evals/live/skills/meaning.ts` tells.
 */
const WEIGHTS = { always: -2.7, to: 11.3, lead: 7, everyday: -10, asks: -2.3 } as const;
/** What the words add when the skills are put in order. More words than `MOST_WORDS`, and a longer lead, say no more. */
const WORDS = 0.2;
const MOST_WORDS = 0.8;
const MOST_LEAD = 0.25;
/** What a skill is not for wins when it is nearer by so much: of what it is for only half is the nearest sentence. */
const AGAINST = 0.12;
/** A second one is named when it is as near as this to the first. */
const AS_NEAR = 0.04;

/** The two nearest, and what speaks for the first of them being meant. */
export function signalsOf(scores: readonly number[], near: Near, asks: boolean) {
  const nearest = near.skills
    .flatMap((n, i) => {
      const words = Math.min(MOST_WORDS, scores[i] ?? 0);
      if (n === null || words < 0 || n.against >= n.to + AGAINST) return [];
      return [{ i, to: n.to, sum: n.to + WORDS * words }];
    })
    .sort((a, b) => b.sum - a.sum);
  const [first, second] = nearest;
  if (first === undefined) return null;
  const lead = Math.min(MOST_LEAD, first.sum - (second?.sum ?? 0));
  const signals = { always: 1, to: first.to, lead, everyday: near.everyday, asks: Number(asks) };
  return { first, second, signals };
}

function meant(scores: readonly number[], near: Near, asks: boolean): number[] {
  const found = signalsOf(scores, near, asks);
  if (found === null) return [];
  const { first, second, signals } = found;
  const sum = (Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]).reduce(
    (all, k) => all + WEIGHTS[k] * signals[k],
    0,
  );
  if (sum < 0) return [];
  return second !== undefined && second.sum > first.sum - AS_NEAR ? [first.i, second.i] : [first.i];
}

/** For each skill how much its words are asked for, below 0 when they say that it is not meant. `asks`: how something is. */
export function wordsOf(said: string, skills: readonly Findable[]): { scores: number[]; asks: boolean } {
  const text = said.slice(0, MAX_SAID);
  const asks = ASKS.test(plain(text));
  return { scores: scoresOf(wordsIn(text).map(repaired), skills.map(knownOf), asks ? ASKED : 1), asks };
}

/** By words alone. Below 0: the words say that this skill is not meant. */
function scoresOf(words: readonly Word[], all: readonly Known[], asks: number): number[] {
  /** A word that many skills have tells them apart badly. */
  const rare = (matches: number[]): number => {
    const n = matches.filter((m) => m >= SURE).length;
    return n <= 1 ? 1 : Math.max(0.3, 1 - Math.log(n) / Math.log(all.length + 1));
  };
  const counted = new Set<string>();
  const said = words.map((w) => {
    const matches = all.map((k) => k.all.match(w));
    // Two words of one meaning ask for one thing.
    const one = String(w.meanings[0] ?? w.stem);
    const again = counted.has(one);
    counted.add(one);
    const isWeak = weak.has(w.stem);
    const isKnown = w.meanings.length > 0 || w.subjects.length > 0 || matches.some((m) => m > 0);
    return { w, matches, again, isWeak, isKnown, worth: isWeak ? COMMON : 1, rare: rare(matches) };
  });
  const once = said.filter((x) => !x.again);
  const sum = <T>(of: readonly T[], n: (x: T) => number): number => of.reduce((all, x) => all + n(x), 0);
  // Of a long sentence only some words are the task, so what is asked grows slower than its length.
  const asked = sum(once, (x) => (x.isKnown ? x.worth : x.isWeak ? 0 : UNKNOWN));
  const need = Math.max(1, Math.sqrt(asked)) * asks;

  return all.map((k, i) => {
    if (
      isNotFor(
        words,
        said.map((x) => ({ w: x.w, worth: x.worth, to: x.matches[i] ?? 0 })),
        k,
      )
    )
      return -1;
    // Everyday words only add to what another word has found.
    if (sum(once, (x) => (x.isWeak ? 0 : (x.matches[i] ?? 0))) < SURE) return 0;
    return sum(once, (x) => (x.matches[i] ?? 0) * x.worth * x.rare) / need;
  });
}

/** Whether the words are rather those for which the skill is not: as much as speaks for it can speak against it. */
function isNotFor(
  words: readonly Word[],
  said: readonly { w: Word; worth: number; to: number }[],
  k: Known,
): boolean {
  if (k.notFor === null) return false;
  const [mine, other] = [nearest(words, k.when), nearest(words, k.against)];
  // Nearly a sentence of its own: "connect an account" is meant, though "my bank account" is not.
  if (mine >= 0.5 && mine > other) return false;
  let [to, against] = [0, 0];
  for (const x of said) {
    // Its own name says neither: it is the subject of both.
    if (k.called.match(x.w) >= SURE) continue;
    const m = k.notFor.match(x.w);
    if (m >= SURE) against += m * x.worth;
    else to += x.to * x.worth;
  }
  return (against > 0.15 && against >= to) || (other >= 0.5 && other > mine);
}
