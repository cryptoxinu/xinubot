import type { HouseGroup, HousePart, HouseRoom, HouseView } from '@xinu/proto';
import type { Kind } from './model.ts';

/** The words of a language that code knows (`shared/grammar/house.<language>.json`). */
export interface Grammar {
  language: string;
  fillers: { start: string[]; end: string[] };
  articles: string[];
  and: string[];
  but: string[];
  in: string[];
  everything: string[];
  every: string[];
  kinds: Partial<Record<Kind, { one: string[]; many: string[] }>>;
  colours: Record<string, { hue: number; saturation: number }>;
  whites: Record<string, number>;
  levels: Record<string, number>;
  numbers: { ones: string[]; tens: Record<string, number>; hundred: string[] };
  percent: string[];
  degrees: string[];
  forms: { say: string[]; ability: string; value?: string | number }[];
  scenes: string[];
}

/** The longest name that the owner gives a thing (rule 27). */
export const MAX_ALIAS = 40;
/** Two chips are drawn; of more, he says which. */
const MOST_CHOICES = 6;

/** The words of a text as they are compared: small letters, no marks, and a comma as a word of its own. */
export function wordsOf(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’'`´]/g, "'")
    .replace(/(\d)[.,](\d)/g, '$1·$2')
    .replace(/([,%°])/g, ' $1 ')
    .replace(/°\s+c\b/g, '°c')
    .replace(/[.!]+\s*$/g, '')
    .replace(/["“”„()]/g, ' ')
    .replace(/([.!?;:])/g, ' $1 ')
    .split(/\s+/)
    .filter((w) => w !== '');
}
export const asWords = (text: string): string => wordsOf(text).join(' ');

/** What a phrase of the owner means in this house. */
export type Meaning =
  | { parts: string[]; how: 'name' | 'room' | 'group' | 'every' | 'everything' }
  /** Several things fit a name for one. */
  | { ask: string[] };

const startsWith = (words: readonly string[], phrase: string): number => {
  const p = phrase.split(' ');
  return p.every((w, i) => words[i] === w) ? p.length : 0;
};
/** The longest phrase of the list that the words start with, by its number of words. */
const longest = (words: readonly string[], phrases: readonly string[]): number =>
  Math.max(0, ...phrases.map((p) => startsWith(words, p)));

/** Every name in the house, for finding what the owner means (R-470). It is made anew for each command. */
export class Names {
  readonly #view: HouseView;
  readonly #g: Grammar;
  readonly #named = new Map<string, string[]>();
  readonly #aliases: Map<string, { part?: string; group?: string }>;
  readonly #rooms: Map<string, HouseRoom>;
  readonly #groups: Map<string, HouseGroup>;
  readonly #kinds: { kind: Kind; one: Set<string>; many: Set<string> }[];

  constructor(view: HouseView, grammar: Grammar) {
    this.#view = view;
    this.#g = grammar;
    this.#aliases = new Map(view.names.map((n) => [n.alias, n]));
    this.#rooms = new Map(view.rooms.map((r) => [this.bare(r.name), r]));
    this.#groups = new Map(view.groups.map((g) => [this.bare(g.name), g]));
    this.#kinds = Object.entries(grammar.kinds).map(([kind, { one, many }]) => ({
      ...{ kind: kind as Kind, one: new Set(one), many: new Set(many) },
    }));
    for (const p of view.parts) {
      const name = this.bare(p.name);
      if (name === '' || (p.nameBy === 'device' && this.#isTaken(name))) continue;
      this.#named.set(name, [...(this.#named.get(name) ?? []), p.id]);
    }
  }

  part = (id: string): HousePart | undefined => this.#view.parts.find((p) => p.id === id);
  group = (id: string): HouseGroup | undefined => this.#groups.values().find((g) => g.id === id);

  /** A phrase without its article, as names are compared. */
  bare(phrase: string | readonly string[]): string {
    const words = typeof phrase === 'string' ? wordsOf(phrase) : [...phrase];
    while (words.length > 1 && this.#g.articles.includes(words[0] ?? '')) words.shift();
    return words.join(' ');
  }

  /**
   * Whether a name that a device gave itself says more than which thing it is. Such a one is shown and never listened
   * to: no device is called "everything", and none takes the name of a room (SEC-433).
   */
  #isTaken(name: string): boolean {
    const words = name.split(' ');
    const { everything, every, but, and } = this.#g;
    const has = (phrases: readonly string[]): boolean =>
      words.some((_, i) => longest(words.slice(i), phrases) > 0);
    return (
      this.#rooms.has(name) ||
      this.#groups.has(name) ||
      this.#kinds.some((k) => k.one.has(name) || k.many.has(name)) ||
      has([...everything, ...every, ...but, ...and])
    );
  }

  scene(phrase: readonly string[]): HouseGroup | null {
    const name = this.bare(phrase);
    const alias = this.#aliases.get(name)?.group;
    const found = alias === undefined ? this.#groups.get(name) : this.group(alias);
    return found?.kind === 'scene' ? found : null;
  }

  /** The order of R-470, point 3. Null when code does not know the phrase. */
  resolve(phrase: readonly string[]): Meaning | null {
    const name = this.bare(phrase);
    if (name === '') return null;
    return this.#whole(name) ?? this.#roomWithKind(phrase) ?? this.#every(phrase) ?? this.#kindAlone(name);
  }

  /** Everything that a phrase after "but" can mean: here a wide reading leaves more alone. */
  resolveAll(phrase: readonly string[]): string[] {
    const name = this.bare(phrase);
    if (name === '') return [];
    const exact = this.resolve(phrase);
    const room = this.#rooms.get(name);
    const group = this.#groups.get(name);
    return [
      ...new Set([
        ...(exact === null ? [] : 'ask' in exact ? exact.ask : exact.parts),
        ...(room === undefined ? [] : this.#inRoom(room).map((p) => p.id)),
        ...(group?.members.map((m) => m.part) ?? []),
        ...this.#view.parts.filter((p) => holds(this.bare(p.name), name)).map((p) => p.id),
      ]),
    ];
  }

  #whole(name: string): Meaning | null {
    const alias = this.#aliases.get(name);
    if (alias?.part !== undefined) return { parts: [alias.part], how: 'name' };
    const named = this.#named.get(name) ?? [];
    if (named.length === 1) return { parts: named, how: 'name' };
    if (named.length > 1) return named.length > MOST_CHOICES ? null : { ask: named };
    const group = alias?.group === undefined ? this.#groups.get(name) : this.group(alias.group);
    return group?.kind === 'group' ? { parts: group.members.map((m) => m.part), how: 'group' } : null;
  }

  #inRoom = (room: HouseRoom): HousePart[] => this.#view.parts.filter((p) => p.room === room.id);

  /** "the kitchen light", "the lights in the kitchen", "everything in the kitchen". */
  #roomWithKind(phrase: readonly string[]): Meaning | null {
    const all = longest(phrase, this.#g.every);
    const words = this.bare(phrase.slice(all)).split(' ');
    for (const [name, room] of this.#rooms) {
      const own = name.split(' ');
      const parts = this.#inRoom(room);
      if (startsWith(words, name) > 0) {
        const found = this.#ofKind(parts, words.slice(own.length).join(' '), all > 0);
        if (found !== null) return found;
      }
      const at = words.length - own.length;
      if (at < 1 || startsWith(words.slice(at), name) === 0) continue;
      const front = words.slice(0, at);
      const word = this.#g.in.find((w) => front.join(' ').endsWith(` ${w}`));
      if (word === undefined) continue;
      const kind = front.slice(0, front.length - word.split(' ').length).join(' ');
      if (this.#g.everything.includes(kind)) return { parts: parts.map((p) => p.id), how: 'everything' };
      const found = this.#ofKind(parts, kind, all > 0);
      if (found !== null) return found;
    }
    return null;
  }

  #ofKind(parts: readonly HousePart[], word: string, all: boolean): Meaning | null {
    const kind = this.#kinds.find((k) => k.one.has(word) || k.many.has(word));
    if (kind === undefined) return null;
    const ids = parts.filter((p) => p.kind === kind.kind).map((p) => p.id);
    if (ids.length === 0) return null;
    if (all || kind.many.has(word)) return { parts: ids, how: 'every' };
    if (ids.length === 1) return { parts: ids, how: 'name' };
    return ids.length > MOST_CHOICES ? null : { ask: ids };
  }

  #every(phrase: readonly string[]): Meaning | null {
    const name = this.bare(phrase);
    const ids = this.#view.parts.map((p) => p.id);
    if (this.#g.everything.includes(name) || this.#g.every.includes(name))
      return { parts: ids, how: 'everything' };
    const all = longest(phrase, this.#g.every);
    if (all === 0) return null;
    const rest = this.bare(phrase.slice(all));
    return this.#ofKind(this.#view.parts, rest, true);
  }

  /** "the lights", and "the lamp" where one or a few things are called that. */
  #kindAlone(name: string): Meaning | null {
    const kind = this.#kinds.find((k) => k.one.has(name) || k.many.has(name));
    if (kind === undefined) return null;
    if (kind.one.has(name)) {
      const called = this.#view.parts
        .filter((p) => p.kind === kind.kind && holds(this.bare(p.name), name))
        .map((p) => p.id);
      if (called.length === 1) return { parts: called, how: 'name' };
      if (called.length > 1) return called.length > MOST_CHOICES ? null : { ask: called };
    }
    return this.#ofKind(this.#view.parts, name, false);
  }
}

/** Whether a name holds these words, whole and side by side. */
const holds = (name: string, words: string): boolean => ` ${name} `.includes(` ${words} `);
