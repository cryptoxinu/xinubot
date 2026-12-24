import type { Json } from '@xinu/proto';
import type { Grammar, Language, Property, Unit, Words } from './grammar.ts';

/** What a thing is to be, as far as the words say it by themselves. */
export type Said = { n: number; unit: Unit | null; isHalf?: true } | { colour: Json } | { white: number };
export type Fact =
  | { is: 'power'; to: 'on' | 'off' }
  | { is: 'way'; to: 'up' | 'down' }
  | { is: 'state'; to: 'locked' | 'closed' | 'open' }
  | { is: 'about'; what: Property }
  | { is: 'value'; said: Said; isAt: boolean }
  | { is: 'fully' }
  | { is: 'home' };

interface Found<T> {
  what: T;
  /** The place of the first word behind it. */
  end: number;
}

/** The words beside the thing: "on", "to 30 percent", "the brightness of". Each of them is one fact. */
export class FactReader {
  readonly #l: Language;
  readonly #g: Grammar;

  constructor(l: Language) {
    this.#l = l;
    this.#g = l.g;
  }

  /** Before the thing. A value or a property there needs its "of" or "on": "dim half the lights" is no level. */
  before(words: Words): Fact[] | null {
    const tied = this.#l.of(this.#g.in).atEnd(words);
    if (tied > 0) {
      const facts = this.#all(words.slice(0, -tied), false);
      if (facts !== null && facts.some(isMeasure)) return facts;
    }
    const facts = this.#all(words, false);
    return facts === null || facts.some(isMeasure) ? null : facts;
  }
  /** After the thing, or with no thing named. `isSaid`: "is" may stand there, as in "make sure that it is off". */
  after = (words: Words, isSaid: boolean): Fact[] | null => this.#all(words, isSaid);

  #all(words: Words, isSaid: boolean): Fact[] | null {
    const facts: Fact[] = [];
    let at = isSaid ? this.#l.of(this.#g.is).at(words, 0) : 0;
    while (at < words.length) {
      const next = this.#next(words, at);
      if (next === null) return null;
      facts.push(...next.what);
      at = next.end;
    }
    return facts;
  }

  #next(words: Words, at: number): Found<Fact[]> | null {
    return this.#tied(words, at) ?? this.#measure(words, at) ?? this.#plain(words, at);
  }

  /** "to 30", "up to about a half", "to off", "in red". */
  #tied(words: Words, at: number): Found<Fact[]> | null {
    const { to, about, ways, in: within } = this.#g;
    const tied = this.#at(to, words, at);
    if (tied > 0) {
      const from = at + tied + this.#at(about, words, at + tied);
      const value = this.#value(words, from + this.#article(words, from)) ?? this.#value(words, from);
      const way = (['up', 'down'] as const).find((w) => this.#at(ways[w], words, at) > 0);
      if (value !== null)
        return {
          what: [
            ...(way === undefined ? [] : [{ is: 'way' as const, to: way }]),
            { is: 'value', said: value.what, isAt: words[at] === 'at' },
          ],
          end: value.end,
        };
      return this.#plain(words, from) ?? this.#measure(words, from);
    }
    const [inside = ''] = within;
    const value = words[at] === inside ? this.#value(words, at + 1) : null;
    return value === null || 'n' in value.what
      ? null
      : { what: [{ is: 'value', said: value.what, isAt: false }], end: value.end };
  }

  /** "30 percent", "a warm white", "the brightness", "a brightness of 40". */
  #measure(words: Words, at: number): Found<Fact[]> | null {
    const value = this.#value(words, at + this.#at(this.#g.one, words, at)) ?? this.#value(words, at);
    if (value !== null) return { what: [{ is: 'value', said: value.what, isAt: false }], end: value.end };
    const from = at + this.#article(words, at);
    for (const [what, list] of Object.entries(this.#g.properties) as [Property, string[]][]) {
      const end = from + this.#at(list, words, from);
      if (end === from) continue;
      const isOf = words[end] === 'of' && this.#value(words, end + 1) !== null;
      return { what: [{ is: 'about', what }], end: isOf ? end + 1 : end };
    }
    return null;
  }
  #at = (list: readonly string[], words: Words, at: number): number => this.#l.of(list).at(words, at);
  #article = (words: Words, at: number): number =>
    this.#at(this.#g.articles, words, at) || this.#at(this.#g.one, words, at);

  /** On, off, up, locked, open, "all the way", "home". */
  #plain(words: Words, at: number): Found<Fact[]> | null {
    const { switched, ways, states, fully, home } = this.#g;
    const all: [readonly string[], Fact][] = [
      ...(['on', 'off'] as const).map((to) => [switched[to], { is: 'power', to }] as [string[], Fact]),
      ...(['up', 'down'] as const).map((to) => [ways[to], { is: 'way', to }] as [string[], Fact]),
      ...(['locked', 'closed', 'open'] as const).map(
        (to) => [states[to], { is: 'state', to }] as [string[], Fact],
      ),
      [fully, { is: 'fully' }],
      [home, { is: 'home' }],
    ];
    for (const [list, fact] of all) {
      const n = this.#at(list, words, at);
      if (n > 0) return { what: [fact], end: at + n };
    }
    return null;
  }

  /** The longest value that stands here. */
  #value(words: Words, at: number): Found<Said> | null {
    const { levels, colours, whites } = this.#g;
    const named = <T>(table: Record<string, T>, said: (v: T) => Said): Found<Said>[] =>
      Object.entries(table)
        .map(([phrase, v]) => ({ words: phrase.split(' '), v }))
        .filter((x) => x.words.every((w, i) => words[at + i] === w))
        .map((x) => ({ what: said(x.v), end: at + x.words.length }));
    const measured = this.#measured(words, at);
    const found = [
      ...named(levels, (n) => ({ n, unit: '%', ...(n === 50 ? { isHalf: true as const } : {}) })),
      ...named(colours, (colour) => ({ colour })),
      ...named(whites, (white) => ({ white })),
      ...(measured === null ? [] : [measured]),
    ];
    return found.sort((a, b) => b.end - a.end)[0] ?? null;
  }

  /** A number with its unit, and "and a half". */
  #measured(words: Words, at: number): Found<Said> | null {
    const glued = /^(\d+(?:·\d+)?)([a-z]+)$/.exec(words[at] ?? '');
    const unitOf = (text: string): Unit | undefined =>
      (Object.keys(this.#g.units) as Unit[]).find((u) => this.#g.units[u].includes(text));
    if (glued !== null) {
      const unit = unitOf(glued[2] ?? '');
      return unit === undefined ? null : { what: { n: figure(glued[1] ?? '', unit), unit }, end: at + 1 };
    }
    const number = this.#number(words, at);
    if (number === null) return null;
    let { n, of } = number;
    const half = this.#l.of(this.#g.and_half).at(words, at + of);
    const point = this.#l.of(this.#g.point).at(words, at + of);
    if (half > 0) [n, of] = [n + 0.5, of + half];
    else if (point > 0) {
      const tenth = this.#number(words, at + of + point);
      if (tenth === null || tenth.n > 9 || !Number.isInteger(tenth.n)) return null;
      [n, of] = [n + tenth.n / 10, of + point + tenth.of];
    }
    const units = (Object.keys(this.#g.units) as Unit[])
      .map((u) => ({ u, of: this.#l.of(this.#g.units[u]).at(words, at + of) }))
      .sort((a, b) => b.of - a.of);
    const [best] = units;
    const unit = best === undefined || best.of === 0 ? null : best.u;
    if (unit === 'k') n = figure(words[at] ?? '', unit) || n;
    return { what: { n, unit }, end: at + of + (best?.of ?? 0) };
  }

  #number(words: Words, at: number): { n: number; of: number } | null {
    const word = words[at] ?? '';
    if (/^\d{1,4}(·\d+)?$/.test(word)) return { n: figure(word, null), of: 1 };
    const { ones, tens, hundred } = this.#g.numbers;
    const whole = this.#l.of(hundred).at(words, at);
    if (whole > 0) return { n: 100, of: whole };
    const base = tens[word];
    if (base === undefined) return ones.includes(word) ? { n: ones.indexOf(word), of: 1 } : null;
    const more = ones.indexOf(words[at + 1] ?? '');
    return more >= 1 && more <= 9 ? { n: base + more, of: 2 } : { n: base, of: 1 };
  }
}

const isMeasure = (f: Fact): boolean => f.is === 'about' || f.is === 'value';
/** "21·5" is a half more than 21, and "2·700" with kelvin behind it is no 2.7. */
const figure = (text: string, unit: Unit | null): number =>
  Number(unit === 'k' && /^\d{1,2}·\d{3}$/.test(text) ? text.replace('·', '') : text.replace('·', '.'));
