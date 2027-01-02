import type { Kind } from './model.ts';

export type Verb =
  | 'set'
  | 'dim'
  | 'raise'
  | 'lower'
  | 'off'
  | 'lock'
  | 'unlock'
  | 'arm'
  | 'disarm'
  | 'open'
  | 'close'
  | 'shut'
  | 'start'
  | 'stop'
  | 'pause'
  | 'resume'
  | 'play'
  | 'dock'
  | 'send';
export type Property = 'level' | 'volume' | 'target' | 'colour';
export type Unit = '%' | 'c' | 'f' | 'k';

/** The words of a language that code knows (`shared/grammar/house.<language>.json`). A phrase is words with spaces. */
export interface Grammar {
  language: string;
  /** Dropped wherever they stand. */
  noise: string[];
  /** What dictation and quick fingers make of a phrase, and the phrase. */
  slips: Record<string, string>;
  /** Words of the language that are never taken for a slip of another one. */
  keep: string[];
  // How a wish begins and ends.
  greet: string[];
  please: string[];
  wish: string[];
  /** "I want the lamp on": a thing and what it is to be, with no verb. */
  want: string[];
  /** Before these a sentence may end in a question mark. */
  ask: string[];
  sure: string[];
  end: string[];
  ask_end: string[];
  // Between the parts of a sentence.
  articles: string[];
  /** Before a value: "a warm white". */
  one: string[];
  and: string[];
  then: string[];
  but: string[];
  keep_alone: string[];
  alone: string[];
  // What it is about.
  in: string[];
  house: string[];
  /** Places that need no "in". */
  there: string[];
  everything: string[];
  /** After an act: what it did not touch. */
  rest: string[];
  other: string[];
  every: string[];
  both: string[];
  it: string[];
  /** "the ones in the kitchen" */
  ones: string[];
  possessive: string;
  /** `apart`: its words are different things, as curtains and blinds are, and not one thing with many names. */
  kinds: Partial<Record<Kind, { one: string[]; many: string[]; apart?: boolean }>>;
  // What it is to be.
  properties: Record<Property, string[]>;
  colours: Record<string, { hue: number; saturation: number }>;
  whites: Record<string, number>;
  levels: Record<string, number>;
  fully: string[];
  about: string[];
  numbers: { ones: string[]; tens: Record<string, number>; hundred: string[] };
  point: string[];
  and_half: string[];
  units: Record<Unit, string[]>;
  to: string[];
  /** What dictation hears of a "to" before a number. */
  to_slips: string[];
  is: string[];
  switched: { on: string[]; off: string[] };
  ways: { up: string[]; down: string[] };
  states: { locked: string[]; closed: string[]; open: string[] };
  home: string[];
  verbs: Record<Verb, string[]>;
  // Scenes.
  scene: string[];
  run: string[];
  save: string[];
}

export type Words = readonly string[];

/** The words of a text as they are compared: small letters, no marks, and a comma as a word of its own. */
export function wordsOf(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’'`´]/g, "'")
    .replace(/(\p{L})[-‐‑](?=\p{L})/gu, '$1 ')
    .replace(/(\d)[.,](\d)/g, '$1·$2')
    .replace(/([,%°])/g, ' $1 ')
    .replace(/°\s+([cf])\b/g, '°$1')
    .replace(/[.!]+\s*$/g, '')
    .replace(/["“”„()]/g, ' ')
    .replace(/([.!?;:])/g, ' $1 ')
    .split(/\s+/)
    .filter((w) => w !== '');
}
export const asWords = (text: string): string => wordsOf(text).join(' ');

/** The phrases of a list by their number of words, the longest first, so that each is looked up and not searched for. */
export class Phrases {
  readonly #all: ReadonlySet<string>;
  readonly #lengths: number[];
  constructor(all: Iterable<string>) {
    this.#all = new Set(all);
    this.#lengths = [...new Set([...this.#all].map((p) => p.split(' ').length))].sort((a, b) => b - a);
  }
  has = (phrase: string): boolean => this.#all.has(phrase);
  /** The number of words of the longest phrase that stands at a place. */
  at(words: Words, at: number): number {
    return (
      this.#lengths.find((n) => at + n <= words.length && this.has(words.slice(at, at + n).join(' '))) ?? 0
    );
  }
  /** The same for a phrase that ends the words. */
  atEnd(words: Words): number {
    return this.#lengths.find((n) => n <= words.length && this.has(words.slice(-n).join(' '))) ?? 0;
  }
  /** Whether one of them stands anywhere in the words. */
  isIn = (words: Words): boolean => words.some((_, i) => this.at(words, i) > 0);
}

/** Every word and every phrase of a language, once. */
export class Language {
  readonly g: Grammar;
  readonly #lists = new Map<readonly string[], Phrases>();
  readonly #words: ReadonlySet<string>;
  readonly #keep: ReadonlySet<string>;

  constructor(g: Grammar) {
    this.g = g;
    this.#words = new Set(phrasesIn(g).flatMap((p) => p.split(' ')));
    this.#keep = new Set(g.keep);
  }
  /** The phrases of one list of the grammar. */
  of(list: readonly string[]): Phrases {
    const made = this.#lists.get(list) ?? new Phrases(list);
    this.#lists.set(list, made);
    return made;
  }

  /** Without the sounds between words, a word said twice, and what dictation makes of a phrase. */
  tidy(given: Words): string[] {
    const noise = this.of(this.g.noise);
    let words = given.filter((w) => !noise.has(w)).filter((w, i, all) => w !== all[i - 1]);
    for (const [slip, meant] of Object.entries(this.g.slips)) {
      const said = slip.split(' ');
      for (let i = 0; i + said.length <= words.length; i++)
        if (said.every((w, k) => words[i + k] === w))
          words = [...words.slice(0, i), ...meant.split(' '), ...words.slice(i + said.length)];
    }
    // "the lights of": nothing ends in an "of".
    if (words.length > 1 && words.at(-1) === 'of' && this.g.switched.off.includes('off'))
      words = [...words.slice(0, -1), 'off'];
    return words;
  }

  #isNumber = (word: string): boolean => /^\d/.test(word) || word in this.g.numbers.tens;

  /**
   * Each way to read the words with those that nobody knows taken for the ones they were meant to be: one letter wrong,
   * missing, too many or changed about. Empty when no word was changed; whoever reads them takes no two that differ.
   */
  meant(words: Words, names: ReadonlySet<string>): string[][] {
    const known = (w: string): boolean => this.#words.has(w) || names.has(w);
    const all = [...new Set([...this.#words, ...names])];
    let ways: string[][] = [[]];
    let isChanged = false;
    for (let i = 0; i < words.length; i++) {
      const word = words[i] ?? '';
      let choices: string[][] = [[word]];
      if (this.g.to_slips.includes(word) && this.#isNumber(words[i + 1] ?? ''))
        [choices, isChanged] = [[['to']], true];
      else if (!known(word) && !this.#keep.has(word) && /^\p{L}+$/u.test(word)) {
        const joined = `${word}${words[i + 1] ?? ''}`;
        const apart = [...word]
          .map((_, k) => [word.slice(0, k), word.slice(k)])
          .filter((two) => two.every((w) => w.length >= 3 && known(w)));
        const near = word.length < 4 ? [] : all.filter((w) => w.length >= 3 && isSlip(word, w));
        const isJoined = joined !== word && known(joined);
        if (isJoined) i += 1;
        const found = isJoined ? [[joined]] : apart.length > 0 ? apart : near.map((w) => [w]);
        if (found.length > 0) [choices, isChanged] = [found, true];
      }
      ways = ways.flatMap((way) => choices.map((c) => [...way, ...c]));
      if (ways.length > MOST_WAYS) return [];
    }
    return isChanged ? ways : [];
  }
}
/** So many ways to read the slips of one sentence are tried. With more of them nobody knows what was meant. */
const MOST_WAYS = 16;

/** Every phrase of a grammar, for the words it knows. */
function phrasesIn(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v === 'boolean') return [];
  if (Array.isArray(v)) return v.flatMap(phrasesIn);
  if (typeof v !== 'object' || v === null) return [];
  return Object.entries(v).flatMap(([k, x]) =>
    k === 'language' ||
    k === 'noise' ||
    k === 'keep' ||
    k === 'slips' ||
    k === 'to_slips' ||
    k === 'possessive'
      ? []
      : typeof x === 'number' || (typeof x === 'object' && x !== null && 'hue' in x)
        ? [k]
        : phrasesIn(x),
  );
}

/** One letter wrong, missing or too many, or two changed about. The first letter is right: "night" is no "light". */
function isSlip(said: string, word: string): boolean {
  if (said[0] !== word[0] || Math.abs(said.length - word.length) > 1) return false;
  let at = 0;
  while (at < said.length && said[at] === word[at]) at += 1;
  const [a, b] = [said.slice(at), word.slice(at)];
  if (a.length === b.length)
    return a.slice(1) === b.slice(1) || (a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2));
  return a.length > b.length ? a.slice(1) === b : a === b.slice(1);
}
