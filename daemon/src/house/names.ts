import type { HouseGroup, HousePart, HouseRoom, HouseView } from '@xinu/proto';
import { type Language, type Words, wordsOf } from './grammar.ts';
import type { Kind } from './model.ts';

/** The longest name that the owner gives a thing (rule 27). */
export const MAX_ALIAS = 40;
/** Two chips are drawn; of more, he says which. */
const MOST_CHOICES = 6;

/** What a phrase of the owner means in this house. */
export type Meaning =
  | {
      parts: string[];
      how: 'name' | 'room' | 'group' | 'every' | 'everything';
      /** "lights", with nothing that says which: in a question it means lights at large. */
      isBare?: true;
    }
  /** Several things fit a name for one. */
  | { ask: string[] };

/** Whether a name holds these words, whole and side by side. */
const holds = (name: string, words: string): boolean => ` ${name} `.includes(` ${words} `);
const byName = (found: string[]): Meaning | null => {
  if (found.length === 1) return { parts: found, how: 'name' };
  return found.length === 0 || found.length > MOST_CHOICES ? null : { ask: found };
};

/** Every name in the house, for finding what the owner means (R-470). It is made anew for each command. */
export class Names {
  readonly #view: HouseView;
  readonly #l: Language;
  /** The names that the owner gave, and those that a device gave itself and that say no more than which it is. */
  readonly #his = new Map<string, string[]>();
  readonly #its = new Map<string, string[]>();
  /** What he once called a part. */
  readonly #said: Map<string, string[]>;
  readonly #aliases: Map<string, { part?: string; group?: string }>;
  readonly #rooms: Map<string, HouseRoom>;
  readonly #groups: Map<string, HouseGroup>;
  readonly #kinds: KindWords[];

  constructor(view: HouseView, language: Language) {
    this.#view = view;
    this.#l = language;
    this.#aliases = new Map(view.names.map((n) => [n.alias, n]));
    this.#said = new Map(view.names.flatMap((n) => (n.part === undefined ? [] : [[n.alias, [n.part]]])));
    this.#rooms = new Map(view.rooms.map((r) => [this.bare(r.name), r]));
    this.#groups = new Map(view.groups.map((g) => [this.bare(g.name), g]));
    this.#kinds = Object.entries(language.g.kinds).map(([kind, { one, many, apart = false }]) => ({
      ...{ kind: kind as Kind, one: new Set(one), many: new Set(many), apart },
    }));
    const add = (to: Map<string, string[]>, name: string, id: string): void => {
      if (name !== '') to.set(name, [...(to.get(name) ?? []), id]);
    };
    for (const p of view.parts) if (p.nameBy === 'owner') add(this.#his, this.bare(p.name), p.id);
    for (const p of view.parts) {
      const name = this.bare(p.name);
      if (p.nameBy === 'device' && !this.#isTaken(name)) add(this.#its, name, p.id);
    }
  }

  part = (id: string): HousePart | undefined => this.#view.parts.find((p) => p.id === id);
  group = (id: string): HouseGroup | undefined => this.#view.groups.find((g) => g.id === id);
  get all(): string[] {
    return this.#view.parts.map((p) => p.id);
  }

  /** A phrase without its article, as names are compared. */
  bare(phrase: string | Words): string {
    const words = typeof phrase === 'string' ? wordsOf(phrase) : [...phrase];
    while (words.length > 1 && this.#l.g.articles.includes(words[0] ?? '')) words.shift();
    return words.join(' ');
  }

  /**
   * Whether a name that a device gave itself says more than which thing it is. Such a one is shown and never listened
   * to: no device is called "everything" or "the lamp off", and none takes what the owner calls a room, the lights of a
   * room or a thing of his own (SEC-433).
   */
  #isTaken(name: string): boolean {
    if (name === '') return true;
    const words = name.split(' ');
    const { everything, every, both, but, and, it, switched, states } = this.#l.g;
    const structure = [
      everything,
      every,
      both,
      but,
      and,
      it,
      switched.on,
      switched.off,
      ...Object.values(states),
    ];
    return (
      this.#rooms.has(name) ||
      this.#groups.has(name) ||
      this.#aliases.has(name) ||
      this.#his.has(name) ||
      this.#called(name, this.#his).length > 0 ||
      this.#kinds.some((k) => k.one.has(name) || k.many.has(name)) ||
      structure.some((phrases) => this.#l.of(phrases).isIn(words)) ||
      this.#placed(words).some(([head]) => this.#kindOf(head.join(' ')) !== undefined)
    );
  }

  /** Each word that stands in a name that is listened to, so that a slip in one of them is seen as one. */
  words(): Set<string> {
    const names = [this.#his, this.#its, this.#rooms, this.#groups, this.#aliases].flatMap((m) => [
      ...m.keys(),
    ]);
    return new Set(names.flatMap((n) => n.split(' ')));
  }
  /** The places inside a name of more than one word: no part of a sentence begins or ends there. */
  inside(words: Words): Set<number> {
    const names = [this.#his, this.#its, this.#rooms, this.#groups, this.#aliases].flatMap((m) => [
      ...m.keys(),
    ]);
    const known = new Set(names.filter((n) => n.includes(' ')));
    const most = Math.max(0, ...[...known].map((n) => n.split(' ').length));
    const cuts = new Set<number>();
    for (let at = 0; at < words.length; at++)
      for (let n = Math.min(most, words.length - at); n > 1; n--)
        if (known.has(words.slice(at, at + n).join(' '))) {
          for (let k = at + 1; k < at + n; k++) cuts.add(k);
          at += n - 1;
          break;
        }
    return cuts;
  }

  scene(phrase: Words): HouseGroup | null {
    const name = this.bare(phrase);
    const alias = this.#aliases.get(name)?.group;
    const found = this.#groups.get(name) ?? (alias === undefined ? undefined : this.group(alias));
    return found?.kind === 'scene' ? found : null;
  }

  /** The order of R-470, point 3. Null when code does not know the phrase. `within`: only what is in that place. */
  resolve(phrase: Words, within: readonly string[] | null = null): Meaning | null {
    const words = [...phrase];
    const { articles, every, both, everything } = this.#l.g;
    if (words.length === 0) return null;
    const name = this.bare(words);
    if (within === null) {
      const whole = this.#whole(name);
      // A blind that is called "Blinds" is still what somebody means who asks about blinds.
      const isAtLarge = this.#kinds.some((k) => k.many.has(words.join(' ')));
      if (whole !== null) return 'parts' in whole && isAtLarge ? { ...whole, isBare: true } : whole;
    }
    if (this.#l.of(everything).has(name)) return { parts: [...(within ?? this.all)], how: 'everything' };
    const two = this.#l.of(both).at(words, 0);
    const all = two > 0 ? two : this.#l.of(every).at(words, 0);
    const rest = this.bare(words.slice(all)).split(' ');
    const count = two > 0 ? 2 : this.#counted(rest);
    const isThis = all > 0 || within !== null || this.#l.of(articles).at(words, 0) > 0;
    const o = { isAll: all > 0, isBare: !isThis, count };
    const head = two === 0 && count !== null ? rest.slice(1) : rest;
    const own = all > 0 ? null : this.#named(head, within);
    const found = [
      this.#ofKind(within ?? this.all, head.join(' '), { ...o, isPlace: within !== null }),
      ...(within === null
        ? this.#placed(head).map(([h, ids]) => this.#inPlace(h, ids, { ...o, isBare: false }))
        : []),
    ].filter((m) => m !== null);
    // "the hall lamp" is the one light in the hall, and it may be the name of one of them. Then he says which.
    if (own !== null)
      return found.find((m) => 'ask' in m && 'parts' in own && m.ask.includes(own.parts[0] ?? '')) ?? own;
    const [first] = found;
    if (first !== undefined) return first;
    const room = this.#rooms.get(name);
    return room === undefined || within !== null || all > 0
      ? null
      : { parts: this.#inRoom(room), how: 'room' };
  }

  /** Everything that a phrase after "but" can mean: here a wide reading leaves more alone. */
  resolveAll(phrase: Words): string[] {
    // "the kitchen ones", "the ones in the kitchen": of whatever is spoken of, what is there.
    const ones = this.#l.of(this.#l.g.ones);
    const said = this.bare(phrase).split(' ');
    const words =
      ones.at(said, 0) > 0 && said.length > 1 ? said.slice(1) : said.slice(0, -ones.atEnd(said) || undefined);
    const name = this.bare(words);
    if (name === '') return [];
    const exact = this.resolve(words);
    const within = this.place(words);
    return [
      ...new Set([
        ...(exact === null ? [] : 'ask' in exact ? exact.ask : exact.parts),
        ...(within ?? []),
        ...this.#view.parts.filter((p) => holds(this.bare(p.name), name)).map((p) => p.id),
      ]),
    ];
  }

  /** A name as it stands: his own, a group, what he once called a thing, and last what a device calls itself. */
  #whole(name: string): Meaning | null {
    const his = this.#his.get(name);
    if (his !== undefined) return byName(his);
    const named = this.#groups.get(name);
    if (named?.kind === 'group') return { parts: named.members.map((m) => m.part), how: 'group' };
    const alias = this.#aliases.get(name);
    if (alias?.part !== undefined) return { parts: [alias.part], how: 'name' };
    const group = alias?.group === undefined ? undefined : this.group(alias.group);
    if (group?.kind === 'group') return { parts: group.members.map((m) => m.part), how: 'group' };
    return byName(this.#its.get(name) ?? []);
  }

  /** A name said a little otherwise: "the desk light" for the desk lamp, "the ceiling light" for a light "Ceiling". */
  #named(head: Words, within: readonly string[] | null): Meaning | null {
    const name = head.join(' ');
    const whole = within === null ? null : this.#whole(name);
    const found = [
      ...(whole === null || !('parts' in whole) || whole.how !== 'name' ? [] : whole.parts),
      ...this.#called(name, this.#his),
      ...this.#called(name, this.#said),
      ...this.#called(name, this.#its),
    ];
    return byName([...new Set(found)].filter((id) => within === null || within.includes(id)));
  }
  #called(name: string, names: Map<string, string[]>): string[] {
    const found: string[] = [];
    for (const k of this.#kinds)
      for (const word of [...k.one, ...k.many]) {
        if (!name.endsWith(` ${word}`)) continue;
        const front = name.slice(0, -word.length - 1);
        const same = [front, ...(k.one.has(word) ? [...k.one].map((w) => `${front} ${w}`) : [])];
        for (const s of same)
          found.push(...(names.get(s) ?? []).filter((id) => this.part(id)?.kind === k.kind));
      }
    return [...new Set(found)];
  }

  #inRoom = (room: HouseRoom): string[] =>
    this.#view.parts.filter((p) => p.room === room.id).map((p) => p.id);

  /** "the kitchen and the hall", "downstairs", "the whole house": what is there. Null when a word of it is no place. */
  place(phrase: Words): string[] | null {
    const and = this.#l.of(this.#l.g.and);
    const inside = this.#l.of(this.#l.g.in);
    const found = new Set<string>();
    let words = [...phrase];
    while (words.length > 0) {
      let n = words.findIndex((_, i) => and.at(words, i) > 0);
      if (n < 0) n = words.length;
      const one = words.slice(0, n);
      const ids = this.#onePlace(one.slice(inside.at(one, 0)));
      if (ids === null) return null;
      for (const id of ids) found.add(id);
      words = words.slice(n);
      while (words.length > 0 && and.at(words, 0) > 0) {
        words = words.slice(and.at(words, 0));
        if (words.length === 0) return null;
      }
    }
    return found.size === 0 ? null : this.all.filter((id) => found.has(id));
  }
  #onePlace(words: Words): string[] | null {
    const name = this.bare(words);
    if (name === '') return null;
    const room = this.#rooms.get(name);
    if (room !== undefined) return this.#inRoom(room);
    const group = this.#groups.get(name);
    if (group?.kind === 'group') return group.members.map((m) => m.part);
    return this.#l.of(this.#l.g.house).has(name) ? this.all : null;
  }
  /** A place that is said by itself behind or before a sentence: "in the kitchen", and "downstairs" with no "in". */
  isPlace = (words: Words): boolean =>
    this.#l.of(this.#l.g.in).at(words, 0) > 0 ||
    this.#l.of(this.#l.g.there).has(words.join(' ')) ||
    this.#groups.get(this.bare(words))?.kind === 'group';

  /** Each way to take a phrase as a thing and a place: "kitchen lights", "lights in the kitchen", "lights downstairs". */
  #placed(words: Words): [Words, string[]][] {
    const out: [Words, string[]][] = [];
    for (let at = 1; at < words.length; at++) {
      const [front, back] = [words.slice(0, at), words.slice(at)];
      if (this.#l.of(this.#l.g.in).at(front, 0) === 0) {
        const before = this.place(front);
        if (before !== null) out.push([back, before]);
      }
      const behind = this.isPlace(back) ? this.place(back) : null;
      if (behind !== null) out.push([front, behind]);
    }
    return out;
  }
  #inPlace(head: Words, ids: readonly string[], o: Asked): Meaning | null {
    const name = this.bare(head);
    if (this.#l.of(this.#l.g.everything).has(name)) return { parts: [...ids], how: 'everything' };
    return (o.isAll ? null : this.#named(head, ids)) ?? this.#ofKind(ids, name, { ...o, isPlace: true });
  }

  #kindOf = (word: string): KindWords | undefined =>
    this.#kinds.find((k) => k.one.has(word) || k.many.has(word));
  /** "the two lamps": how many he says there are. */
  #counted(words: Words): number | null {
    const n = this.#l.g.numbers.ones.indexOf(words[0] ?? '');
    return n >= 2 && words.length > 1 ? n : null;
  }

  /** "the lights"; "the lamp" where there is one; and of several the ones that are called so. */
  #ofKind(among: readonly string[], word: string, o: Asked & { isPlace: boolean }): Meaning | null {
    const kind = this.#kindOf(word);
    if (kind === undefined) return null;
    const every = among.filter((id) => this.part(id)?.kind === kind.kind);
    // "Close the curtains" leaves the blinds, where some of them are called curtains.
    const stem = word.replace(/s$/, '');
    const so = every.filter((id) => {
      const name = this.bare(this.part(id)?.name ?? '');
      return holds(name, stem) || holds(name, `${stem}s`);
    });
    const ids = kind.apart && so.length > 0 ? so : every;
    if (ids.length === 0 || (o.count !== null && (o.count !== ids.length || !kind.many.has(word))))
      return null;
    if (o.isAll || kind.many.has(word))
      return { parts: ids, how: 'every', ...(o.isBare && !o.isPlace ? { isBare: true as const } : {}) };
    if (ids.length === 1) return { parts: ids, how: 'name' };
    const called = [this.#his, this.#its]
      .flatMap((m) => [...m].filter(([name]) => holds(name, word)).flatMap(([, of]) => of))
      .filter((id) => ids.includes(id));
    return byName(called.length > 1 ? called : ids);
  }
}
interface KindWords {
  kind: Kind;
  one: ReadonlySet<string>;
  many: ReadonlySet<string>;
  apart: boolean;
}
interface Asked {
  isAll: boolean;
  isBare: boolean;
  count: number | null;
}
