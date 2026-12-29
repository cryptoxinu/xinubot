import type { Json } from '@xinu/proto';
import { type Decimal, compare, format, parse, scaled } from '../documents/decimal.ts';
import { isOneThing } from '../runtime/one-thing.ts';
import type { FieldDef, Pattern, Slot, Values } from '../trackers/types.ts';
import { digitsOf, isCurrency, same } from '../trackers/values.ts';
import { daysAt } from './days.ts';
import { type Read, currenciesOf, numbersAt } from './numbers.ts';
import {
  ASKING,
  ASKS,
  COPULA,
  HELPS,
  LITTLE,
  NO_NAME,
  OWNER,
  SMALL,
  TURNS,
  isKnownUnit,
  measureOf,
} from './tables.ts';
import { type Token, phraseEnd, tokensOf } from './tokens.ts';

/** Whoever says more than this tells a story, and a model reads that. */
const MOST_TOKENS = 30;
const MOST_CHARS = 240;
/** A name of a thing has no more words. */
const MOST_NAME = 6;
/** So many places are tried before a sentence counts as one that no pattern reads. */
const MOST_STEPS = 20_000;
/** A figure that is so many times the usual one, or so small a part of it, was heard in another way than it was meant. */
const FAR = 20;

export interface Reading {
  fields: readonly FieldDef[];
  /** The day of the owner on which it is said. */
  today: string;
  /** What a clock shows them now, for a field with a time. */
  now?: { local: string; timeZone: string };
  /** The currencies in which they have figures in this space. */
  currencies?: ReadonlySet<string>;
  /** What this field held before, by which "1,200" is a thousand steps or a little more than one kilometre. */
  before?: (field: string) => readonly number[];
  /**
   * Of a tracker whose rows are the owner's own things: whether one of this name is there. A name before the first word of
   * a pattern says whose or which thing it is, and "Annas Konto" looks like "Sparkassen Konto". So only a model begins one.
   */
  isTheirs?: (field: string, name: string) => boolean;
}

type Part = { phrases: readonly (readonly string[])[] } | { slot: Slot; field: FieldDef };
export const PLACE = /^\{([a-z][a-z0-9_]*)\}$/;
const wordsIn = (text: string): string[] => tokensOf(text).map((t) => t.word);
/** The parts of a pattern in their order. Without a place for them its values stand behind its words. */
function partsOf(p: Pattern, fields: readonly FieldDef[]): Part[] {
  const slotOf = (name: string): Part[] => {
    const slot = p.slots.find((s) => s.field === name);
    const field = fields.find((f) => f.name === name);
    return slot === undefined || field === undefined ? [] : [{ slot, field }];
  };
  const named = p.words.flatMap((w): Part[] => {
    const place = PLACE.exec(w)?.[1];
    return place === undefined ? [{ phrases: w.split('|').map(wordsIn) }] : slotOf(place);
  });
  return named.some((x) => 'slot' in x) ? named : [...named, ...p.slots.flatMap((s) => slotOf(s.field))];
}

/** A mark of a quotation. What stands in one was said by somebody else, or is a title, and no code can tell. */
const QUOTED = /["“”„‟«»‹›]|(?<![\p{L}\p{N}])['‘’‚‛]|['‘’](?![\p{L}\p{N}])/u;
/** "Anna's account", "the kids' account". */
const OF_SOMEBODY = /['’]s?(?!\p{L})/iu;
/** Whether the words are a statement that can be a row: short, and neither a question nor a wish to see something. */
export const mayBeEntry = (words: string): boolean =>
  words.trim() !== '' &&
  words.length <= MOST_CHARS &&
  !QUOTED.test(words) &&
  !words.includes('?') &&
  !ASKS.test(words) &&
  !ASKING.test(words);

/**
 * The row that a sentence is by this pattern, which has to account for all of it: whatever is left over may change what was
 * meant. Null when it is none, and when it can be read in more than one way.
 */
export function readBy(p: Pattern, words: string, how: Reading): Values | null {
  const found = readings(p, words, how);
  if (found.length < 2) return found[0] ?? null;
  const usual = found.filter((v) => isUsual(v, how));
  return usual.length === 1 ? (usual[0] ?? null) : null;
}

/** Every row that this sentence can be by a pattern. */
export function readings(p: Pattern, words: string, how: Reading): Values[] {
  if (!mayBeEntry(words)) return [];
  const all = tokensOf(words);
  return all.length === 0 || all.length > MOST_TOKENS ? [] : new Reader(p, words, all, how).read();
}

/** Whether each number of a reading is of the size that this field has had. */
function isUsual(v: Values, { fields, before }: Reading): boolean {
  return fields.every(({ name, type }) => {
    const n = v[name];
    if (type !== 'number' || typeof n !== 'number') return true;
    const old = [...(before?.(name) ?? [])].sort((a, b) => a - b);
    const middle = old[Math.floor(old.length / 2)];
    return middle !== undefined && Math.abs(n) <= middle * FAR && Math.abs(n) * FAR >= middle;
  });
}

class Reader {
  readonly #parts: readonly Part[];
  readonly #text: string;
  readonly #all: readonly Token[];
  readonly #how: Reading;
  readonly #days: readonly (readonly Read<string>[])[];
  readonly #found: Values[] = [];
  /** An amount goes one way or the other, and the sentence has to prove which. */
  readonly #isMoney: boolean;
  /** The place of the first word that the pattern names itself. */
  readonly #first: number;
  #steps = 0;

  constructor(p: Pattern, text: string, all: readonly Token[], how: Reading) {
    this.#parts = partsOf(p, how.fields);
    this.#text = text;
    this.#all = all;
    this.#how = how;
    this.#days = all.map((_, i) => daysAt(all, i, how.today));
    this.#isMoney = this.#parts.some((x) => 'slot' in x && x.field.type === 'money');
    this.#first = this.#parts.findIndex((x) => 'phrases' in x);
  }

  read(): Values[] {
    if (this.#parts.length > 0) this.#from(0, 0, {}, null);
    return this.#steps > MOST_STEPS ? [] : this.#found;
  }

  #from(i: number, n: number, values: Values, day: string | null): void {
    if (++this.#steps > MOST_STEPS) return;
    const part = this.#parts[n];
    if (i === this.#all.length) {
      if (part === undefined) this.#add(values, day);
      return;
    }
    if (this.#isLittle(i, n)) this.#from(i + 1, n, values, day);
    if (day === null) for (const d of this.#days[i] ?? []) this.#from(d.to, n, values, d.value);
    if (part === undefined) return;
    if ('phrases' in part) {
      for (const phrase of part.phrases) {
        const to = phraseEnd(this.#all, i, phrase);
        if (to !== null) this.#from(to, n + 1, values, day);
      }
      return;
    }
    for (const { to, value } of this.#valuesAt(i, n, part))
      this.#from(to, n + 1, { ...values, [part.field.name]: value }, day);
  }

  /** Whether the word at `i`, before this part of the pattern, says nothing of what happened and of who did it. */
  #isLittle(i: number, n: number): boolean {
    const word = this.#all[i]?.word ?? '';
    if (!LITTLE.has(word)) return false;
    // "Hatte ich" is the owner, and "hatte Anna" is not.
    const isTheirs = [i - 1, i + 1].some((x) => OWNER.has(this.#all[x]?.word ?? ''));
    if (HELPS.has(word) && n > this.#first && !isTheirs) return false;
    if (!this.#isMoney) return true;
    const part = this.#parts[n];
    return !TURNS.has(word) && !(COPULA.has(word) && part !== undefined && 'phrases' in part);
  }

  /** The day is this one when none is said. One that no field holds must not be lost. */
  #add(values: Values, day: string | null): void {
    const { fields, today, now } = this.#how;
    const field = fields.find((f) => (f.type === 'date' || f.type === 'datetime') && !(f.name in values));
    const isToday = day === null || day === today;
    if (!isToday && field?.type !== 'date') return;
    const when: Json | undefined =
      field?.type === 'date' ? (day ?? today) : field === undefined ? undefined : now;
    const row = field === undefined || when === undefined ? values : { ...values, [field.name]: when };
    if (!this.#found.some((x) => same(x, row))) this.#found.push(row);
  }

  #valuesAt(i: number, nth: number, { slot, field }: Extract<Part, { slot: Slot }>): Read<Json>[] {
    switch (field.type) {
      case 'number':
        return this.#numbers(i, slot.unit).flatMap(({ to, value }) => {
          const n = Number(format(value));
          const back = parse(String(n));
          return back !== null && compare(back, value) === 0 ? [{ to, value: n }] : [];
        });
      case 'money':
        return this.#amounts(i, slot.unit);
      case 'select':
        return (field.options ?? []).flatMap((o) => {
          const to = phraseEnd(this.#all, i, wordsIn(o));
          return to === null ? [] : [{ to, value: o }];
        });
      case 'text':
        return this.#names(i).filter(({ value }) => nth > this.#first || this.#isOfOwner(field.name, value));
      case 'date':
        return [...(this.#days[i] ?? [])];
      case 'datetime':
      case 'person':
      case 'url':
        return [];
    }
  }

  /** A number with its unit, in the unit of the field. A field with one is filled by a number that says one, too. */
  #numbers(i: number, unit: string | undefined): Read<Decimal>[] {
    const all = this.#all;
    const word = all[i]?.word ?? '';
    // "A mile" is one of them, and "a" says nothing before anything else.
    const isOne =
      ['a', 'an', 'one', 'ein', 'eine', 'einen'].includes(word) && isKnownUnit(all[i + 1]?.word ?? '');
    const reads = [...numbersAt(all, i), ...(isOne ? [{ to: i + 1, value: { c: 1n, e: 0 } }] : [])];
    if (unit === undefined) return reads;
    const wanted = measureOf(unit);
    return reads.flatMap(({ to, value }) => {
      const said = all[to]?.word;
      if (said === undefined) return [];
      const { kind, times } = measureOf(said);
      if (kind !== wanted.kind) return [];
      const [top, bottom] = [value.c * times[0], wanted.times[0]];
      // An hour is 60 minutes, and 50 minutes are no exact part of an hour.
      const { c, e } = scaled({ c: top, e: value.e }, wanted.times[1] - times[1]);
      return c % bottom === 0n ? [{ to: to + 1, value: parse(format({ c: c / bottom, e })) ?? value }] : [];
    });
  }

  /** `4,20`, `€4.20`, `4 euro 20`, "four twenty". */
  #amounts(i: number, unit: string | undefined): Read<Json>[] {
    const all = this.#all;
    const before = currenciesOf(all[i]?.word ?? '');
    const at = before.length > 0 ? i + 1 : i;
    const reads = [...numbersAt(all, at), ...this.#thousands(at), ...this.#spokenPrice(at)];
    return reads.flatMap(({ to, value }): Read<Json>[] => {
      const behind = before.length > 0 ? [] : currenciesOf(all[to]?.word ?? '');
      const codes = before.length > 0 ? before : behind;
      const currency = this.#currency(codes, unit);
      if (currency === null) return [];
      const end = behind.length > 0 ? to + 1 : to;
      const cents = all[end];
      const more =
        behind.length > 0 && value.e === 0 && cents?.kind === 'number' && /^\d\d$/.test(cents.word)
          ? [{ to: end + 1, value: { c: value.c * 100n + BigInt(cents.word), e: 2 } }]
          : [];
      return [{ to: end, value }, ...more].flatMap((x) => {
        const minor = minorOf(x.value, currency);
        return minor === null ? [] : [{ to: x.to, value: { minor, currency } }];
      });
    });
  }
  /** `5k` of money is five thousand. Of a road it is not. */
  #thousands(i: number): Read<Decimal>[] {
    const [n, k] = [this.#all[i], this.#all[i + 1]];
    if (n?.kind !== 'number' || k?.word !== 'k' || k.from !== n.to) return [];
    return numbersAt(this.#all, i)
      .filter((x) => x.to === i + 1)
      .map(({ value }) => ({ to: i + 2, value: scaled(value, -3) }));
  }
  #spokenPrice(i: number): Read<Decimal>[] {
    const [whole, cents] = [this.#all[i], this.#all[i + 1]].map((t) => SMALL.get(t?.word ?? ''));
    if (whole === undefined || cents === undefined || whole > 19 || cents < 10) return [];
    const more = numbersAt(this.#all, i + 1).filter((x) => x.value.e === 0 && x.value.c < 100n);
    return more.map(({ to, value }) => ({ to, value: { c: BigInt(whole) * 100n + value.c, e: 2 } }));
  }
  /** The one that is meant: what is said, what the tracker counts in, or the only one that they have here. */
  #currency(said: readonly string[], unit: string | undefined): string | null {
    const own = unit !== undefined && isCurrency(unit) ? unit : null;
    const [first] = said;
    if (said.length === 1 && first !== undefined) return first;
    const known = [...(this.#how.currencies ?? [])].filter((c) => said.length === 0 || said.includes(c));
    if (own !== null && (said.length === 0 || said.includes(own))) return own;
    return known.length === 1 ? (known[0] ?? null) : null;
  }

  /** A name before the first word of the pattern is the one that has or does it. */
  #isOfOwner(field: string, name: string): boolean {
    return !OF_SOMEBODY.test(name) && this.#how.isTheirs?.(field, name) !== false;
  }

  /** The name of a thing as it was written, without the little words around it. */
  #names(i: number): Read<string>[] {
    const out: Read<string>[] = [];
    if (LITTLE.has(this.#all[i]?.word ?? '')) return out;
    for (let to = i; to < this.#all.length && to - i < MOST_NAME; to++) {
      const t = this.#all[to];
      const isDay = (this.#days[to]?.length ?? 0) > 0;
      if (t === undefined || t.kind !== 'word' || isDay || NO_NAME.has(t.word)) break;
      if (this.#isMoney && TURNS.has(t.word)) break;
      // "Gekauft hat Anna Schuhe": a hat has no name behind it.
      if (to > i && HELPS.has(this.#all[i]?.word ?? '')) break;
      const value = this.#text.slice(this.#all[i]?.from, t.to);
      // "Paid lunch, call Ana 12 euros": a comma is no word, and what stands behind it is something else.
      if (!isOneThing(value)) break;
      if (!LITTLE.has(t.word)) out.push({ to: to + 1, value });
    }
    return out;
  }
}

/** In the smallest unit. Null for more places than this currency has. */
function minorOf(value: Decimal, currency: string): number | null {
  const places = digitsOf(currency);
  if (value.e > places) return null;
  const minor = Number(format(scaled(value, -places)));
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Whether a pattern says anything of its own: one that is only places would read half of all that is said. */
export const saysSomething = (p: Pattern): boolean =>
  p.words
    .filter((w) => !PLACE.test(w))
    .some((w) => {
      const ways = w.split('|').map(wordsIn);
      return ways.every((all) => all.some((x) => !LITTLE.has(x) && !NO_NAME.has(x)));
    });
