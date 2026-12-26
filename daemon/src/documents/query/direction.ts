import { type Decimal, ZERO, compare, parse } from '../decimal.ts';
import type { Table } from '../tables.ts';
import { listed, plural } from '../telling.ts';
import type { SheetQuery } from '../types.ts';
import { folded } from './conditions.ts';
import type { Field, Fields, Row } from './fields.ts';
import { QUANTITY } from './units.ts';

/**
 * Amounts whose sign stands in a letter beside them, as in the files of many German banks: `84,15` and `S`. Added as
 * they stand, money that went out and money that came in make one sum that nobody asked for.
 */

/** What goes out and what comes in, as banks write it. */
const PAIRS: readonly (readonly [out: string, into: string])[] = [
  ['s', 'h'],
  ['soll', 'haben'],
  ['d', 'c'],
  ['dr', 'cr'],
  ['debit', 'credit'],
  ['débit', 'crédit'],
  ['debe', 'haber'],
  ['dare', 'avere'],
  ['débito', 'crédito'],
  ['-', '+'],
];
const WORDS = new Set(PAIRS.flat());
const NAMED =
  /soll|haben|(?:^|[^\p{L}])(?:s\s?\/\s?h|d\s?\/\s?c|dr\s?\/\s?cr|c\s?\/\s?d|cr\s?\/\s?dr|debits?|credits?|d[ée]bit[oe]?s?|cr[ée]dit[oe]?s?|vorzeichen|sign|direction|\+\s?\/\s?-)(?=$|[^\p{L}])/iu;
/** `Card: Debit` says how somebody paid, and not which way the money went. */
const CARD = /card|karte|payment|zahl(?:ungs)?art|method|carte|tarjeta/iu;
/** The day on which a bank counts a movement stands in no other file. */
const VALUE_DAY = /^(?:valuta|wertstellung|wert|value date|date de valeur|fecha valor|data valuta)/iu;
/** In the files of bookkeepers the letter speaks of an account of theirs, where `S` can add. */
const BOOKS = /gegenkonto|kennzeichen|ohne soll|contra account|ledger/iu;

export interface Direction {
  /** The name of its column. */
  name: string;
  column: number;
  /** The rows whose amount goes out or comes in, with the word that says so. */
  out: ReadonlySet<number>;
  into: ReadonlySet<number>;
  words: readonly [out: string, into: string];
}

/** The columns of a table that say which way an amount goes. */
function directionsOf(t: Table): Direction[] {
  return t.names.flatMap((name, i): Direction[] => {
    const column = t.range.left + i;
    const [seen, rows] = [new Map<string, string>(), new Map<number, string>()];
    for (const at of t.rows) {
      const text = t.grid.textOf(t.grid.findIn(at, column))?.trim() ?? '';
      if (text === '') continue;
      const key = folded(text);
      // Nearly every column ends here, at its first cell.
      if (!WORDS.has(key)) return [];
      rows.set(at, key);
      if (!seen.has(key)) seen.set(key, text);
      if (seen.size > 2) return [];
    }
    const pair = PAIRS.find((p) => [...seen.keys()].every((k) => p.includes(k)));
    const isNamed = NAMED.test(name);
    // One letter alone is a word like any other, but under such a name.
    if (seen.size === 0 || pair === undefined || (seen.size === 1 && !isNamed) || CARD.test(name)) return [];
    const [out, into] = pair;
    const of = (key: string): Set<number> => new Set([...rows].flatMap(([at, k]) => (k === key ? [at] : [])));
    return [
      {
        ...{ name, column, out: of(out), into: of(into) },
        words: [seen.get(out) ?? out, seen.get(into) ?? into],
      },
    ];
  });
}

/** The columns of a table that speak of the amounts in others. */
export class Directions {
  readonly #table: Table;
  readonly #all: Direction[];
  /** The table is what a bank gives of an account, by the names of its columns. */
  readonly #isBank: boolean;

  constructor(t: Table) {
    this.#table = t;
    this.#all = directionsOf(t);
    this.#isBank = t.names.some((n) => VALUE_DAY.test(n.trim())) && !t.names.some((n) => BOOKS.test(n));
  }

  /** The letters that speak of this column, null when none does or its amounts have signs of their own. */
  of(f: Field): Direction | null {
    if (this.#all.length === 0 || f.isTaken || f.part !== null || f.table !== this.#table) return null;
    const { type, name } = f.info;
    if ((type !== 'number' && type !== 'mixed') || QUANTITY.test(name)) return null;
    // Behind its amount, or else the nearest one.
    const far = (d: Direction): number => {
      const by = d.column - f.column.column;
      return by > 0 ? by * 2 - 1 : -by * 2;
    };
    const [near] = this.#all.toSorted((a, b) => far(a) - far(b));
    if (near === undefined) return null;
    for (const at of [...near.out, ...near.into]) {
      const n = this.#amount(f, at);
      if (n !== null && compare(n, ZERO) < 0) return null;
    }
    return near;
  }
  #amount(f: Field, at: number): Decimal | null {
    const v = f.value({ at, other: null });
    return v.kind === 'number' ? parse(v.text) : null;
  }

  /** Both ways stand among these rows. */
  isMixed(d: Direction, rows: readonly Row[]): boolean {
    return rows.some((r) => d.out.has(r.at)) && rows.some((r) => d.into.has(r.at));
  }
  /**
   * A file of a bank with the letter right behind the amount, and one for each: there `S` is money that went out, and
   * nothing else can be meant.
   */
  isSure(d: Direction, f: Field, rows: readonly Row[]): boolean {
    return (
      this.#isBank &&
      d.column === f.column.column + 1 &&
      rows.every((r) => d.out.has(r.at) || d.into.has(r.at) || this.#amount(f, r.at) === null)
    );
  }
}

const BY_SIZE: ReadonlySet<string> = new Set(['lt', 'lte', 'gt', 'gte']);
/** The columns whose amounts a figure adds or compares. */
const measuredIn = (q: SheetQuery): string[] => [
  ...new Set(
    (q.measures ?? []).flatMap((m) =>
      m.column === undefined || m.fn === 'count' || m.fn === 'count_distinct' ? [] : [m.column],
    ),
  ),
];

export interface Signed {
  /** Columns of figures whose letters are sure, by their name in small letters. */
  sure: ReadonlyMap<string, Direction>;
  /** Those of which it is only likely. */
  likely: ReadonlyMap<string, Direction>;
  doubts: string[];
  notes: string[];
}
/** Looks at the letters beside every amount of a question. `kept`: the rows that meet its conditions. */
export function signedOf(q: SheetQuery, fields: Fields, kept: readonly Row[]): Signed {
  const all = new Directions(fields.table);
  const [sure, likely] = [new Map<string, Direction>(), new Map<string, Direction>()];
  const [doubts, notes]: [string[], string[]] = [[], []];
  const ways = (d: Direction): string => {
    const count = (of: ReadonlySet<number>): number =>
      new Set(kept.filter((r) => of.has(r.at)).map((r) => r.at)).size;
    return `"${d.name}" says ${d.words[0]} for ${plural(count(d.out), 'row')} and ${d.words[1]} for ${count(d.into)}`;
  };
  for (const name of measuredIn(q)) {
    const f = fields.get(name);
    const d = all.of(f);
    if (d === null) continue;
    // A figure for each way adds nothing that does not belong together.
    if ((q.groupBy ?? []).some((n) => fields.get(n).column.column === d.column)) continue;
    if (!all.isMixed(d, kept)) {
      const [some] = kept.filter((r) => d.out.has(r.at) || d.into.has(r.at));
      if (some !== undefined)
        notes.push(
          `Every amount of "${f.label}" here is one that ${d.out.has(some.at) ? `went out ("${d.words[0]}"` : `came in ("${d.words[1]}"`} in "${d.name}"); it is given without a sign.`,
        );
      continue;
    }
    if (all.isSure(d, f, kept)) {
      sure.set(name.trim().toLowerCase(), d);
      notes.push(
        `The amounts of "${f.label}" have no sign: ${ways(d)}. Those with ${d.words[0]} were taken as money that went out, with a minus.`,
      );
    } else likely.set(name.trim().toLowerCase(), d);
  }
  const isGrouped = q.measures !== undefined || q.groupBy !== undefined;
  const bySize = [
    ...(q.where ?? []).filter((c) => BY_SIZE.has(c.op)).map((c) => c.field),
    ...(isGrouped ? [] : (q.sort ?? []).map((s) => s.field)),
  ];
  const isShown = (d: Direction): boolean =>
    q.columns === undefined || q.columns.some((c) => fields.get(c).column.column === d.column);
  const told = new Set<string>();
  const look = (name: string, says: (d: Direction, label: string) => string | null): void => {
    const f = fields.get(name);
    const d = all.of(f);
    if (d === null || !all.isMixed(d, kept)) return;
    const line = says(d, f.label);
    if (line !== null && !told.has(line)) doubts.push(line);
    if (line !== null) told.add(line);
  };
  for (const name of bySize)
    look(
      name,
      (d, label) =>
        `"${label}" was compared without the sign that stands beside it: ${ways(d)}. Add a condition on "${d.name}" for one of them.`,
    );
  if (!isGrouped)
    for (const name of q.columns ?? [])
      look(name, (d, label) =>
        isShown(d)
          ? null
          : `The amounts of "${label}" are given without the sign that stands beside them: ${ways(d)}. Ask for "${d.name}" too.`,
      );
  return { sure, likely, doubts, notes };
}
/** One sentence on amounts whose letters may be meant as a sign. */
export const likelyText = (all: ReadonlyMap<string, Direction>, said: string): string => {
  const names = [...new Set([...all.values()].map((d) => `"${d.name}"`))];
  const [d] = all.values();
  const [out, into] = d?.words ?? ['', ''];
  return `${listed(names)} says beside each amount which way it goes, ${out} or ${into}, and the figure adds both as they stand. With a minus for ${out}, ${said}. Group by ${listed(names)}, or keep one of them.`;
};
