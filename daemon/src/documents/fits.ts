import { type IsFit, Steps, runBeside } from './beside.ts';
import { type Figures, isIndex } from './sums.ts';

/**
 * Which rows could be the sum of others. `sums.ts` weighs a match against chance and says what a row most likely is;
 * here nothing is explained away, because an answer is called exact only when no row of it can be a sum. A row counts
 * that is the sum of all others, of a group that a column names, of the rows beside it that make one block, or of all
 * above or below it, and so does each total of a table that falls whole into groups that fit.
 *
 * One thing alone speaks for a row, and that is what it is called. A lamp that is as much as a chair and a desk in the
 * north, and is no sum in the south, is a lamp; and what is called `South` like other rows is no sum of the north.
 */

export interface Hit {
  /** It is more likely a sum than a row like any other. */
  isLikely: boolean;
}
export interface Names {
  /** By the row: the number of its text, -1 for none. */
  ids: Int32Array;
  /** Most rows have one here, so a row without one leaves something out. */
  isMost: boolean;
  /** Whether it says what a row is. A day or a year only says which rows belong together. */
  isName: boolean;
}
export interface FitsOf {
  columns: readonly Figures[];
  names: readonly Names[];
  /** A name such as `World` or `All regions`, which is rather that of a sum. */
  isWide: (row: number) => boolean;
  /** 1 for each row that a total adds up which says that it is one. */
  parts: Uint8Array;
}

/** A sum of so many rows of whole numbers can miss by half a one for each, but for no more than this part of it. */
const MOST_OFF = 0.01;
const LEVELS = 4;
/** Tables of more rows fall into groups by so many matches that their number alone shows it. */
const MOST_PARSED = 2_000;
/** Of the reading as a whole: for one group, and for all groups of one question. */
const MOST_STEPS = 50_000;
const MOST_IN_ALL = 400_000;
/** From so many rows on the first or the last can be the sum of all others, however small it is. */
const EDGED = 5;
/** With so many groups some fit by chance. */
const MANY = 30;
/** Of so many groups one look says how many fit by chance. */
const CLEAR = 1000;
const MOST_NAMES = 12;
const MOST_PAIRS = 1_000_000;
const FEW = 5;

interface Numbers {
  values: Float64Array;
  /** Half of the last place that the numbers show. */
  half: number;
  /** 1, 2, 3, …, and so many of them that nobody would add them up. */
  isIndex: boolean;
  isLong: boolean;
}
/** A row that can be a sum, and the rows that it would add up. */
interface Match extends Hit {
  row: number;
  parts: readonly number[] | Int32Array;
}
type Add = (row: number, isLikely: boolean, parts: Match['parts']) => void;
/** A row of an answer that equals some rows right above or right below it. */
export interface Beside {
  /** From the first to the last. */
  parts: readonly number[];
  isAbove: boolean;
  /** To the last digit, and not only as far as each of them was rounded. */
  isEqual: boolean;
}
/** The rows that were found, with how many groups were looked at. */
interface Pass {
  hits: Map<number, Hit>;
  looked: number;
}

/** Half of the last place in which any of these numbers has a digit: 0.005 for 12.35, and 500 for 24,000. */
export function halfOf({ values, places }: Figures): number {
  let place = 10 ** -Math.min(places, 6);
  const scale = 10 ** Math.min(places, 6);
  for (let ten = 10; ten <= 1e9; ten *= 10) {
    let isAny = false;
    for (const v of values) {
      if (Number.isNaN(v) || v === 0) continue;
      isAny = true;
      if (Math.round(v * scale) % ten !== 0) return place / 2;
    }
    if (!isAny) break;
    place = ten / scale;
  }
  return place / 2;
}

export class Fits {
  readonly #numbers: Numbers[];
  readonly #names: readonly Names[];
  readonly #keys: Int32Array[];
  readonly #isWide: FitsOf['isWide'];
  readonly #hasGroups: boolean;
  readonly #parts: Uint8Array;
  /** 1 for each row with a wide name, or without the one that tells the others apart. */
  readonly #said: Uint8Array;
  /** For the sums of the names, made once: there are never more names than rows. */
  #left = 0;
  readonly #room: { sums: Float64Array; sizes: Float64Array; parts: Int32Array };

  constructor(o: FitsOf) {
    this.#numbers = o.columns.map((c) => ({
      ...{ values: c.values, half: halfOf(c) },
      ...{ isIndex: isIndex(c.values), isLong: c.values.length > FEW },
    }));
    this.#parts = o.parts;
    const n = o.parts.length + 1;
    this.#room = { sums: new Float64Array(n), sizes: new Float64Array(n), parts: new Int32Array(n) };
    this.#names = o.names.slice(0, MOST_NAMES);
    this.#keys = this.#names.flatMap(({ ids }) => (isRepeated(ids) ? [ids] : []));
    this.#hasGroups = this.#names.some(({ ids, isName }) => isName && isRepeated(ids));
    const keys = [...this.#keys];
    // Two together, as each region of each year.
    if (keys.length < 5)
      for (const [i, a] of keys.entries()) for (const b of keys.slice(i + 1)) this.#keys.push(both(a, b));
    this.#isWide = o.isWide;
    // A region that is written once is missing in the rows below it, and yet each of them has a name of its own.
    const own = this.#names
      .filter((n) => n.isName && n.isMost)
      .map(({ ids }) => ({ ids, count: ids.reduce((n, id) => Math.max(n, id + 1), 0) }))
      .reduce<{ ids: Int32Array; count: number } | null>(
        (a, b) => (a !== null && a.count >= b.count ? a : b),
        null,
      );
    this.#said = o.parts.map((_, row) => (this.#isWide(row) || (own?.ids[row] ?? 0) < 0 ? 1 : 0));
  }

  /**
   * The rows of these groups that can be the sum of others of their group. `of`: the columns of numbers that are asked
   * for, all of them without it.
   */
  in(groups: readonly Int32Array[], of?: readonly number[]): Map<number, Hit> {
    const numbers = this.#asked(of);
    this.#left = MOST_IN_ALL;
    const all = new Map<number, Hit>();
    let open = groups.filter((rows) => rows.length > 2);
    let isChance = false;
    // Again at what is left without the sums that were found: a total of totals.
    for (let level = 0; level < LEVELS && open.length > 0; level++) {
      const { hits, looked } = this.#look(open, numbers, level === 0);
      if (level === 0) isChance = looked >= MANY && this.#isChance(open, numbers, { hits, looked });
      // Then only a row counts that says more than its number.
      const kept = isChance ? new Map([...hits].filter(([row]) => this.isSaid(row))) : hits;
      for (const row of this.#saidBeside(open, numbers))
        if (!kept.has(row)) kept.set(row, { isLikely: true });
      if (kept.size === 0) break;
      for (const [row, hit] of kept) all.set(row, hit);
      open = open.map((rows) => rows.filter((row) => !kept.has(row))).filter((rows) => rows.length > 2);
    }
    return all;
  }
  /** Whether a row looks like a sum by its names as well: one that names a whole, or none where the others have one. */
  isSaid(row: number): boolean {
    return this.#isWide(row) || this.#names.some(({ ids, isMost }) => isMost && (ids[row] ?? -1) < 0);
  }

  #asked(of: readonly number[] | undefined): Numbers[] {
    const asked = of === undefined ? this.#numbers : of.flatMap((i) => this.#numbers[i] ?? []);
    return asked.filter((c) => !c.isIndex || (of !== undefined && !c.isLong));
  }

  /** Rows with a wide or a missing name that are the sum of some rows beside them, though the others stand alone. */
  #saidBeside(groups: readonly Int32Array[], numbers: readonly Numbers[]): number[] {
    if (!this.#said.includes(1)) return [];
    const steps = new Steps();
    let looked = 0;
    const found = (by: number): number[] => {
      const out = new Set<number>();
      for (const c of numbers) {
        const own = by === 0 ? c : turn(c, by);
        const isFit: IsFit = (row, sum, parts, size) =>
          isSum(sum, at(own.values, row), parts, own.half, size, true);
        for (const rows of groups)
          rows.forEach((row, k) => {
            if (this.#said[row] !== 1 || this.#parts[row] === 1) return;
            if (by === 0) looked++;
            if (runBeside(own, rows, k, isFit, steps) !== null) out.add(row);
          });
      }
      return [...out];
    };
    const hits = found(0);
    if (hits.length === 0 || looked < MANY) return hits;
    // Where many rows leave a name out, as a remark that few have, some of them fit by chance.
    const mean = found(3).length;
    return hits.length > mean + 2 * Math.sqrt(mean) ? hits : hits.filter((row) => this.#isWide(row));
  }

  /**
   * The rows of an answer that equal some rows beside them, whatever they are called. In an honest list that comes by
   * chance too, so it is no doubt. `of` as above; without it a row has to fit in each column that it has a number in.
   */
  beside(groups: readonly Int32Array[], of?: readonly number[]): Map<number, Beside> {
    const out = new Map<number, Beside>();
    const numbers = this.#asked(of);
    const steps = new Steps();
    const found: Match[] = [];
    for (const rows of groups)
      rows.forEach((row, k) => {
        if (this.#parts[row] === 1) return;
        const runs = numbers.flatMap((c) => {
          const v = at(c.values, row);
          if (Number.isNaN(v) || v === 0) return [];
          const isFit: IsFit = (_, sum, parts, size) => isSum(sum, v, parts, c.half, size);
          const run = runBeside(c, rows, k, isFit, steps);
          if (run === null) return [null];
          const sum = run.parts.reduce((n, p) => n + (at(c.values, p) || 0), 0);
          return [{ ...run, parts: [...run.parts], isEqual: Math.abs(sum - v) <= Math.abs(v) * 1e-9 }];
        });
        const run = runs.find((r) => r !== null);
        if (run == null || (of === undefined && runs.includes(null))) return;
        out.set(row, run);
        found.push({ row, isLikely: false, parts: run.parts });
      });
    const named = this.#asNamed(found, groups);
    for (const row of out.keys()) if (!named.has(row)) out.delete(row);
    return out;
  }

  /** Whether as many are found when each number stands beside another name. */
  #isChance(groups: readonly Int32Array[], numbers: readonly Numbers[], { hits, looked }: Pass): boolean {
    if (hits.size === 0 || hits.size * 2 >= looked) return false;
    const turned = (looked < CLEAR ? [3, 7] : [3]).map(
      (n) =>
        this.#look(
          groups,
          numbers.map((c) => turn(c, n)),
          true,
        ).hits.size,
    );
    const mean = turned.reduce((a, b) => a + b, 0) / turned.length;
    return mean >= 0.5 && hits.size <= mean + 2 * Math.sqrt(mean);
  }

  #look(groups: readonly Int32Array[], numbers: readonly Numbers[], isFirst: boolean): Pass {
    const found: Match[] = [];
    const add: Add = (row, isLikely, parts) => {
      if (this.#parts[row] !== 1) found.push({ row, isLikely, parts });
    };
    let looked = 0;
    for (const rows of groups) {
      let own = 0;
      for (const c of numbers) {
        own = Math.max(own, this.#byName(c, rows, add) + besides(c, rows, this.#keys, this.#said, add));
        // Where a column names the groups, the rows above another are none.
        if (isFirst && !this.#hasGroups) atEdges(c, rows, this.#said, add);
        const { totals, isLikely, steps } = inWhole(c, rows, this.#left);
        this.#left -= steps;
        for (const row of totals) add(row, isLikely, []);
      }
      looked += own;
    }
    return { hits: this.#asNamed(found, groups), looked };
  }

  /** The sum of all others, or of the others of one name. */
  #byName(c: Numbers, rows: Int32Array, add: Add): number {
    const { values } = c;
    let looked = 0;
    const { sums, sizes, parts } = this.#room;
    for (const ids of [null, ...this.#keys]) {
      let groups = 0;
      for (const row of rows) {
        const id = ids === null ? 0 : at32(ids, row);
        if (id >= 0) sums[id] = sizes[id] = parts[id] = 0;
      }
      for (const row of rows) {
        const v = at(values, row);
        const id = ids === null ? 0 : at32(ids, row);
        if (v === 0 || Number.isNaN(v) || id < 0) continue;
        sums[id] = at(sums, id) + v;
        sizes[id] = at(sizes, id) + Math.abs(v);
        if ((parts[id] = at32(parts, id) + 1) === 3) groups++;
      }
      const hits: [row: number, parts: number][] = [];
      /** Those that miss by more than a small part of the sum. */
      const loose: [row: number, parts: number][] = [];
      if (groups === 0) continue;
      for (const row of rows) {
        const v = at(values, row);
        const id = ids === null ? 0 : at32(ids, row);
        if (id < 0 || v === 0 || Number.isNaN(v)) continue;
        const n = at32(parts, id) - 1;
        if (n < 2 || !isSum(at(sums, id) - v, v, n, c.half, at(sizes, id), true)) continue;
        if (this.#said[row] === 1 || isSum(at(sums, id) - v, v, n, c.half, at(sizes, id)))
          hits.push([row, n]);
        else if (n + 1 >= EDGED) loose.push([row, n]);
      }
      // One among many groups is chance. The total of each year is none.
      const isEach = (n: number): boolean => groups === 1 || (n > 1 && (n + hits.length) * 2 >= groups);
      if (loose.length > 0 && isEach(loose.length)) {
        const edges = edgesOf(c, rows, ids);
        const own = loose.filter(([row]) => edges.has(row));
        if (isEach(own.length)) hits.push(...own);
      }
      looked = Math.max(looked, groups);
      if (hits.length === 0) continue;
      const members = new Map<number, number[]>(hits.map(([row]) => [ids?.[row] ?? 0, []]));
      for (const row of rows) members.get(ids === null ? 0 : (ids[row] ?? -1))?.push(row);
      for (const [row, n] of hits)
        add(
          row,
          groups === 1 ? n > 2 : hits.length > 1 && hits.length * 2 >= groups,
          members.get(ids?.[row] ?? 0) ?? [],
        );
    }
    return looked;
  }

  /** Those whose names are the names of such a sum. */
  #asNamed(found: readonly Match[], groups: readonly Int32Array[]): Map<number, Hit> {
    const out = new Map<number, Hit>();
    if (found.length === 0) return out;
    const own = new Set(found.map((m) => m.row));
    /** Whether most rows with the text of this one are no sum. */
    const isShared = this.#names.map(({ ids }) => {
      const counts = new Map<number, { all: number; hits: number }>();
      for (const row of own) counts.set(ids[row] ?? -1, { all: 0, hits: 0 });
      for (const rows of groups)
        for (const row of rows) {
          const c = counts.get(ids[row] ?? -1);
          if (c === undefined) continue;
          c.all++;
          if (own.has(row)) c.hits++;
        }
      return (row: number): boolean => {
        const c = counts.get(ids[row] ?? -1);
        return c !== undefined && c.hits * 2 < c.all;
      };
    });
    const hasName = this.#names.some((n) => n.isName);
    for (const { row, isLikely, parts } of found) {
      const isSaid = this.isSaid(row);
      let [isOwn, isRight] = [!hasName, true];
      this.#names.forEach(({ ids, isName }, k) => {
        const id = ids[row] ?? -1;
        if (id < 0) return;
        if (isShared[k]?.(row) !== true) isOwn ||= isName;
        // What it shares with others has to be what all of its parts share.
        else if (!parts.every((p) => p === row || ids[p] === id)) isRight = false;
      });
      if (!isSaid && (!isOwn || !isRight)) continue;
      out.set(row, { isLikely: isLikely || isSaid || out.get(row)?.isLikely === true });
    }
    return out;
  }
}

const at = (values: Float64Array, row: number): number => values[row] ?? NaN;
/**
 * Whether these parts can add up to this number: exactly, or with each of them rounded by itself. `isSmall`: something
 * else speaks for a sum, so it may miss by any part of a small number.
 */
export function isSum(
  sum: number,
  v: number,
  parts: number,
  half: number,
  size: number,
  isSmall = false,
): boolean {
  const off = Math.abs(sum - v);
  if (off <= size * 1e-9) return true;
  const most = half * (parts + 1);
  return off <= (isSmall ? most : Math.min(most, Math.abs(v) * MOST_OFF)) * (1 + 1e-9);
}
/** The first and the last row with a number, of all or of each name. */
function edgesOf({ values }: Numbers, rows: Int32Array, ids: Int32Array | null): Set<number> {
  const [first, last] = [new Map<number, number>(), new Map<number, number>()];
  for (const row of rows) {
    const id = ids === null ? 0 : at32(ids, row);
    if (id < 0 || Number.isNaN(at(values, row))) continue;
    if (!first.has(id)) first.set(id, row);
    last.set(id, row);
  }
  return new Set([...first.values(), ...last.values()]);
}

/** Whether a column names some of its rows alike, and not all. */
function isRepeated(ids: Int32Array): boolean {
  let most = -1;
  let filled = 0;
  for (const id of ids) {
    if (id > most) most = id;
    if (id >= 0) filled++;
  }
  return most > 0 && most + 1 < filled;
}
function both(a: Int32Array, b: Int32Array): Int32Array {
  const [most, width] = [a, b].map((ids) => ids.reduce((n, id) => Math.max(n, id + 1), 0)) as [
    number,
    number,
  ];
  if (most * width <= MOST_PAIRS) {
    // Few names: a list with a place for each pair is much faster than a map.
    const places = new Int32Array(most * width);
    let count = 0;
    return a.map((x, i) => {
      const y = at32(b, i);
      if (x < 0 || y < 0) return -1;
      const key = x * width + y;
      return (places[key] ||= ++count) - 1;
    });
  }
  const known = new Map<number, number>();
  return a.map((x, i) => {
    const y = b[i] ?? -1;
    if (x < 0 || y < 0) return -1;
    const key = x * 2 ** 26 + y;
    let id = known.get(key);
    if (id === undefined) known.set(key, (id = known.size));
    return id;
  });
}
/** The same numbers, each some rows further on. */
function turn(c: Numbers, by: number): Numbers {
  const n = c.values.length;
  return { ...c, values: c.values.map((_, i) => c.values[(i + by) % n] ?? NaN) };
}

/** The row before or behind a block of rows of one name, when it is the sum of the block. */
function besides(
  c: Numbers,
  rows: Int32Array,
  keys: readonly Int32Array[],
  said: Uint8Array,
  add: Add,
): number {
  let looked = 0;
  const n = rows.length;
  let hits: [row: number, from: number, to: number][] = [];
  // Asked twice for every block of rows, so nothing is made here before a sum is near.
  const look = (k: number, others: number, parts: number, size: number, from: number, to: number): void => {
    if (k < 0 || k >= n) return;
    const row = at32(rows, k);
    const v = at(c.values, row);
    // `others` without the row itself when it stands in the block.
    const sum = k >= from && k < to ? others - v : others;
    if (v === 0 || !isSum(sum, v, parts, c.half, size, true)) return;
    if (said[row] === 1 || isSum(sum, v, parts, c.half, size)) hits.push([row, from, to]);
  };
  for (const ids of keys)
    // An empty cell can say what the one above it says.
    for (const isFilled of [false, true]) {
      let isBlank = false;
      hits = [];
      let blocks = 0;
      for (let from = 0; from < n;) {
        const id = ids[at32(rows, from)] ?? -1;
        let [to, sum, size, parts] = [from, 0, 0, 0];
        for (; to < n; to++) {
          const own = ids[at32(rows, to)] ?? -1;
          if (own < 0) isBlank = true;
          if (to > from && own !== id && !(isFilled && own < 0)) break;
          const v = at(c.values, at32(rows, to));
          if (Number.isNaN(v) || v === 0) continue;
          sum += v;
          size += Math.abs(v);
          parts++;
        }
        if (parts > 1 && (id >= 0 || isFilled)) {
          blocks++;
          look(from - 1, sum, parts, size, from, to);
          look(to, sum, parts, size, from, to);
          // The first or the last row of the block itself, as the name of a region over its parts.
          if (parts > 2) {
            look(from, sum, parts - 1, size, from, to);
            look(to - 1, sum, parts - 1, size, from, to);
          }
        }
        from = to;
      }
      looked = Math.max(looked, blocks);
      for (const [row, a, b] of hits)
        add(row, hits.length > 1 && hits.length * 2 >= blocks, rows.subarray(a, b));
      if (!isBlank) break;
    }
  return looked;
}
const at32 = (rows: Int32Array, i: number): number => rows[i] ?? 0;

/** A row that is the sum of all above it, or of all below. */
function atEdges(c: Numbers, rows: Int32Array, said: Uint8Array, add: Add): void {
  for (const way of [1, -1]) {
    let [sum, size, parts] = [0, 0, 0];
    for (let k = way > 0 ? 0 : rows.length - 1; k >= 0 && k < rows.length; k += way) {
      const row = at32(rows, k);
      const v = at(c.values, row);
      if (Number.isNaN(v) || v === 0) continue;
      if (parts > 1 && isSum(sum, v, parts, c.half, size, said[row] === 1))
        add(row, false, way > 0 ? rows.subarray(0, k) : rows.subarray(k + 1));
      [sum, size, parts] = [sum + v, size + Math.abs(v), parts + 1];
    }
  }
}

/** How far a total reaches with its parts, and the totals among them. */
interface Node {
  end: number;
  totals: readonly number[];
  /** One of them adds up more than one row. */
  isReal: boolean;
}
/** The totals of a table that is nothing but totals, each beside its parts, and perhaps one of all. */
function inWhole(
  c: Numbers,
  all: Int32Array,
  left: number,
): { totals: readonly number[]; isLikely: boolean; steps: number } {
  const none = { totals: [], isLikely: false, steps: 0 };
  const rows = all.filter((row) => !Number.isNaN(at(c.values, row)));
  if (rows.length < 3 || rows.length > MOST_PARSED) return none;
  const values = Array.from(rows, (row) => at(c.values, row));
  if (values.some((v) => v < 0)) return none;
  const steps = { taken: 0, most: 0 };
  for (const isBelow of [false, true]) {
    const own = isBelow ? values.toReversed() : values;
    for (const [from, to] of [
      [0, own.length],
      [1, own.length],
      [0, own.length - 1],
    ] as const) {
      const part = own.slice(from, to);
      steps.most = Math.min(left, steps.taken + MOST_STEPS);
      const totals = parsed(part, c.half, steps);
      if (totals === null) continue;
      const extra = from > 0 ? own[0] : to < own.length ? own.at(-1) : undefined;
      const top = totals.roots.reduce((n, i) => n + (part[i] ?? 0), 0);
      if (extra !== undefined && !isSum(top, extra, part.length, c.half, top)) continue;
      const places = [
        ...totals.all.map((i) => i + from),
        ...(extra === undefined ? [] : [from > 0 ? 0 : own.length - 1]),
      ];
      return {
        totals: places.map((i) => rows[isBelow ? own.length - 1 - i : i] ?? 0),
        // Where every second row is as much as the one beside it, a few prices that come again say the same.
        isLikely: places.length * 2 <= rows.length,
        steps: steps.taken,
      };
    }
  }
  return { ...none, steps: steps.taken };
}
/** Reads the numbers as totals with their parts behind them, from the first to the last. Null when they are none. */
function parsed(
  values: readonly number[],
  half: number,
  steps: { taken: number; readonly most: number },
): { roots: number[]; all: number[] } | null {
  const n = values.length;
  const known: (Node[] | undefined)[] = [];
  /** How far this row can reach as a total. Most tables end at the first one, so each is asked only when it is met. */
  const nodesOf = (i: number): Node[] => (known[i] ??= reached(i));
  const reached = (i: number): Node[] => {
    const v = values[i] ?? 0;
    // The ways through the rows behind it: where one stands, and what it has added up.
    let open = [{ at: i + 1, sum: 0, parts: 0, totals: [] as readonly number[], isReal: false }];
    const seen = new Set<string>();
    const found = new Map<number, Node>();
    while (open.length > 0 && steps.taken < steps.most) {
      const next: typeof open = [];
      for (const way of open) {
        steps.taken++;
        if (way.parts > 0 && isSum(way.sum, v, way.parts, half, way.sum)) {
          const isReal = way.isReal || (way.parts > 1 && v > 0);
          const before = found.get(way.at);
          if (before === undefined || (isReal && !before.isReal))
            found.set(way.at, { end: way.at, totals: [i, ...way.totals], isReal });
        }
        const sum = way.sum + (values[way.at] ?? NaN);
        if (!(sum <= v * (1 + MOST_OFF))) continue;
        for (const to of [{ end: way.at + 1, totals: [], isReal: false }, ...nodesOf(way.at)]) {
          const key = `${to.end}:${sum}`;
          const isReal = way.isReal || to.isReal;
          if (seen.has(`${key}:true`) || (!isReal && seen.has(`${key}:false`))) continue;
          seen.add(`${key}:${isReal}`);
          next.push({
            ...{ at: to.end, sum, parts: way.parts + 1, isReal },
            totals: to.totals.length === 0 ? way.totals : [...way.totals, ...to.totals],
          });
        }
      }
      open = next;
    }
    return [...found.values()];
  };
  // The table is one total behind another, and no row is left between them.
  const ways: ({ roots: number[]; all: number[]; isReal: boolean } | null)[] = Array.from(
    { length: n + 1 },
    () => null,
  );
  ways[0] = { roots: [], all: [], isReal: false };
  for (let i = 0; i < n; i++) {
    const way = ways[i];
    if (way == null) continue;
    for (const node of nodesOf(i)) {
      const isReal = way.isReal || node.isReal;
      const there = ways[node.end];
      if (there == null || (isReal && !there.isReal))
        ways[node.end] = { roots: [...way.roots, i], all: [...way.all, ...node.totals], isReal };
    }
  }
  const whole = ways[n];
  return whole?.isReal === true ? whole : null;
}
