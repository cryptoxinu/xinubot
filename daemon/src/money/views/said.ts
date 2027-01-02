import type { Json } from '@xinu/proto';
import { figuresIn } from '../../capture/numbers.ts';
import { type Decimal, compare, magnitude, multiply, parse } from '../../documents/decimal.ts';
import { currencyOf } from '../../documents/formats.ts';
import { numbersIn } from '../../trackers/evidence.ts';
import { textOf } from '../../trackers/types.ts';
import { digitsOf, folded } from '../../trackers/values.ts';

/** Words for many, and the zeros that each stands for. */
const MANY: Readonly<Record<string, number>> = {
  ...{ hundred: 2, hundert: 2, k: 3, thousand: 3, tausend: 3, tsd: 3 },
  ...{ m: 6, mn: 6, mio: 6, million: 6, millions: 6, millionen: 6 },
};
const TIMES =
  /(\d(?:[\d.,'’\u00a0\u202f ]*\d)?)(?:([km])|[ \u00a0-]*(hundred|thousand|mn|mio|millions?|hundert|tausend|tsd|millionen))(?!\p{L})/giu;
/** Small numbers as people say them. `One` is left out: it is a word for a thing as well. */
const SMALL: Readonly<Record<string, number>> = {
  ...{ two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11 },
  ...{ twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70 },
  ...{ eighty: 80, ninety: 90, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9 },
  ...{ zehn: 10, elf: 11, zwölf: 12, zwanzig: 20, dreißig: 30, vierzig: 40, fünfzig: 50, sechzig: 60 },
  ...{ siebzig: 70, achtzig: 80, neunzig: 90 },
};
/** Names of a currency in a sentence. A dollar is that of many countries. */
const NAMED: readonly [RegExp, readonly string[]][] = [
  [/€|\beuros?\b/iu, ['EUR']],
  [/£|\b(?:pounds?|quid|pfund)\b/iu, ['GBP']],
  [/\$|\b(?:dollars?|bucks)\b/iu, ['USD', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD']],
  [/¥/u, ['JPY', 'CNY']],
  [/\byen\b/iu, ['JPY']],
  [/\b(?:franken|swiss francs?)\b/iu, ['CHF']],
  [/zł|\bzlot(?:y|ys|ych)\b/iu, ['PLN']],
];
const CODE = /(?<![\p{L}\p{N}])(?:[A-Z]{3}|eur|usd|gbp|chf|jpy|cad|aud)(?!\p{L})/gu;
/** Words that say of what kind a name is, and not which one is meant. */
const KIND = new Set(['account', 'konto', 'the', 'my']);

const wordsIn = (text: string): string[] => folded(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** What stands in the words of the owner: a figure, a name, a currency. Code looks, no model does. */
export class SaidWords {
  readonly #text: string;
  readonly #numbers: Decimal[];
  readonly #words: ReadonlySet<string>;
  readonly #currencies: ReadonlySet<string>;
  /** No figure stands there in digits. */
  readonly #isSpelled: boolean;

  constructor(text: string) {
    this.#text = text;
    this.#isSpelled = !/\d/.test(text);
    const digits = text
      .replace(/\p{L}+/gu, (w) => String(SMALL[w.toLowerCase()] ?? w))
      .replace(/\b(?:an?|eine?) (?=(?:hundred|thousand|million|hundert|tausend)\b)/giu, '1 ');
    this.#numbers = [
      ...numbersIn(digits).flatMap((n) => parse(n) ?? []),
      ...[...digits.matchAll(TIMES)].flatMap(([, body = '', short, long]) => {
        const zeros = MANY[(short ?? long ?? '').toLowerCase()] ?? 0;
        return numbersIn(body).flatMap((n) => {
          const d = parse(n);
          return d === null ? [] : [multiply(d, { c: 10n ** BigInt(zeros), e: 0 })];
        });
      }),
      // What a sentence is read by when no model is asked: "two hundred forty" is one number there (L91c).
      ...figuresIn(text),
    ].map(magnitude);
    this.#words = new Set(wordsIn(text));
    this.#currencies = new Set([
      ...NAMED.flatMap(([form, codes]) => (form.test(text) ? codes : [])),
      ...[...text.matchAll(CODE)].flatMap(([code]) => currencyOf(code) ?? []),
    ]);
  }

  /** Whether this number stands there, without its sign. */
  counts(v: Decimal): boolean {
    return this.#numbers.some((n) => compare(n, magnitude(v)) === 0);
  }
  number(v: Json): boolean {
    const d = parse(textOf(v));
    return d !== null && this.counts(d);
  }
  amount({ minor, currency }: { minor: number; currency: string }): boolean {
    const d = parse(String(minor));
    if (d === null) return false;
    const places = digitsOf(currency);
    if (this.counts({ c: d.c, e: d.e + places })) return true;
    // "Twelve fifty" is what somebody says for 12.50.
    const [size, one] = [Math.abs(minor), 10 ** places];
    const part = size % one;
    return (
      this.#isSpelled &&
      part > 0 &&
      [(size - part) / one, part].every((n) => this.counts({ c: BigInt(n), e: 0 }))
    );
  }
  /** Each word of a name or a remark. */
  names(value: string): boolean {
    const all = wordsIn(value);
    const own = all.filter((w) => !KIND.has(w));
    return all.length > 0 && (own.length === 0 ? all : own).every((w) => this.#words.has(w));
  }
  /** `none`: the owner names no currency at all. */
  currency(code: string): 'named' | 'another' | 'none' {
    if (this.#currencies.has(code)) return 'named';
    return this.#currencies.size === 0 ? 'none' : 'another';
  }
  has(form: RegExp): boolean {
    return form.test(this.#text);
  }
}
