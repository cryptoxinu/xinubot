/**
 * Which rows of a table are the sum of others, by their numbers alone. A name proves nothing here: a total may be called
 * anything or nothing. A match can also be chance, so each one is weighed: how many would this table have if none of its
 * rows were a total? Only what chance does not explain is told.
 */

/** Of so many tables without a total one may be told to have one. */
const RISK = 0.04;
/** From here on it is more likely that a row is a total than that its number is chance. */
const LIKELY = 0.02;
const MOST_COLUMNS = 24;
const MOST_PLACES = 6;
/** With numbers under zero a sum can come back to any value, so no more rows than this are added up for one. */
const WINDOW = 200;
/** Additions in one table. Behind it no row is tried any more. */
const MOST_STEPS = 40_000_000;
/** Totals of totals of totals. */
const MOST_LEVELS = 6;

/** The numbers of one column, NaN where a row has none, and the most decimal places that one of them has. */
export interface Figures {
  values: Float64Array;
  places: number;
}

/** Whether these are 1, 2, 3, …: the numbers of the rows. */
export function isIndex(values: Float64Array): boolean {
  let last = NaN;
  for (const v of values) {
    if (Number.isNaN(v)) continue;
    if (!Number.isNaN(last) && v !== last + 1) return false;
    last = v;
  }
  return true;
}

/** The same in steps of the last decimal place. */
class Numbers {
  readonly values: Float64Array;
  readonly isSigned: boolean;
  /** 1, 2, 3, …: the numbers of the rows, of which the third is the sum of the others. */
  readonly isIndex: boolean;
  readonly #isWhole: boolean;
  /** What a one of the file is here. */
  readonly #one: number = 1;
  readonly #mean: number;
  /** What nearly all of them are a multiple of, and what all of them are. */
  readonly #round: number = 1;
  readonly #step: number = 1;

  constructor({ values, places }: Figures) {
    this.values = values.slice();
    const n = values.length;
    this.isSigned = values.some((v) => v < 0);
    this.isIndex = isIndex(values);
    this.#isWhole = places <= MOST_PLACES;
    if (this.#isWhole) this.#one = 10 ** places;
    let [size, count] = [0, 0];
    const tens = [0, 0, 0, 0, 0];
    let common = 0;
    for (let k = 0; k < n; k++) {
      const v = this.values[k] ?? NaN;
      if (Number.isNaN(v)) continue;
      const scaled = this.#isWhole ? Math.round(v * this.#one) : v;
      this.values[k] = scaled;
      if (scaled === 0) continue;
      size += Math.abs(scaled);
      count++;
      if (!this.#isWhole) continue;
      if (common !== 1) common = divisor(common, Math.abs(scaled));
      for (let t = 0, ten = 10; t < tens.length && scaled % ten === 0; t++, ten *= 10)
        tens[t] = (tens[t] ?? 0) + 1;
    }
    this.#mean = count === 0 ? 0 : size / count;
    if (!this.#isWhole) this.#step = this.#round = this.#mean * 2e-9;
    else {
      this.#step = Math.max(1, common);
      this.#round = Math.max(this.#step, 10 ** (tens.findLastIndex((c) => c >= 0.7 * count) + 1));
    }
  }

  at(i: number): number {
    return this.values[i] ?? NaN;
  }
  /** Whether two are one number: exactly so, but for what a program that counts in binary may be off by. */
  isSame(a: number, b: number, size: number): boolean {
    return Math.abs(a - b) <= (this.#isWhole ? Math.max(0.25, size * 4e-15) : size * 1e-9);
  }
  /** The same where each part was rounded before the sum, or after it: some steps off for many rows. */
  isAbout(a: number, b: number, rows: number): boolean {
    return this.#isWhole && Math.abs(a - b) <= this.#step * roundedBy(rows);
  }
  isCount(v: number, rows: number): boolean {
    return v === rows * this.#one;
  }
  /** Half a step of the file, or a rounding to fewer places. */
  isMean(v: number, mean: number): boolean {
    return Math.abs(mean - v) <= Math.max(1, Math.abs(mean) * 0.005);
  }
  /** How likely it is that sums of rows beside one another meet this value by chance. */
  chance(v: number): number {
    if (this.#mean === 0) return 1;
    const step = v % this.#round === 0 || !this.#isWhole ? this.#round : this.#step;
    // A small one is met only by even smaller ones.
    const reach = this.isSigned ? 6 : Math.min(1, Math.abs(v) / (2 * this.#mean));
    return Math.min(1, step * Math.max(reach / this.#mean, this.#density(v)));
  }
  /**
   * How many sums of rows beside one another lie near this value, for each start and each step, by the sums that this
   * column really has. Numbers of a file are seldom spread evenly: among many small ones there are far more sums.
   */
  #density(v: number): number {
    this.#sums ??= this.#sample();
    const { bins, starts } = this.#sums;
    const at = binOf(v);
    const near = [at - 1, at, at + 1].reduce((n, b) => n + (bins.get(b) ?? 0), 0);
    const width = Math.abs(v) * (2 ** (2 / PER_OCTAVE) - 2 ** (-1 / PER_OCTAVE));
    return (near + 0.5) / (Math.max(1, starts) * width);
  }
  #sums: { bins: Map<number, number>; starts: number } | null = null;
  #sample(): { bins: Map<number, number>; starts: number } {
    const own = this.values.filter((v) => v !== 0 && !Number.isNaN(v));
    const most = own.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
    const bins = new Map<number, number>();
    const step = Math.max(1, Math.floor(own.length / MOST_STARTS));
    let starts = 0;
    for (let from = 0; from < own.length - 1; from += step) {
      starts++;
      let sum = own[from] ?? 0;
      for (let k = from + 1; k < Math.min(own.length, from + WINDOW); k++) {
        sum += own[k] ?? 0;
        if (Math.abs(sum) > 2 * most && !this.isSigned) break;
        if (sum !== 0) bins.set(binOf(sum), (bins.get(binOf(sum)) ?? 0) + 1);
      }
    }
    return { bins, starts };
  }
}
const MOST_STARTS = 400;
const PER_OCTAVE = 4;
/** Values of about one size share a bin, those under zero apart. */
const binOf = (v: number): number =>
  (v < 0 ? -1000 : 0) + Math.floor(Math.log2(Math.max(1e-9, Math.abs(v))) * PER_OCTAVE);
const roundedBy = (rows: number): number => Math.max(1, Math.round(Math.sqrt(rows) / 2));
function divisor(a: number, b: number): number {
  let [x, y] = [a, b];
  while (y !== 0) [x, y] = [y, x % y];
  return x;
}

/** The rows that add up to one, and how well. */
interface Match {
  /** Places in the list of rows, both counted. */
  from: number;
  to: number;
  rows: number;
  /** Columns whose numbers fit and are no zero, and columns that do not fit. */
  same: number[];
  off: number;
  /** How likely it is that this row fits by chance somewhere. */
  chance: number;
  /** It fits but for some steps of rounding. */
  isRough?: boolean;
}

/**
 * What a row says of itself. `sure`: a total by its name. `formula`: it adds up its own column. `part`: a total of rows
 * that the table names. `figure`: an average or another figure that is no sum. `name`: the word in a longer name.
 * `person`: a word such as Max, which can be a figure and a name.
 */
export type Sign = 'sure' | 'formula' | 'part' | 'figure' | 'name' | 'person';
const isOnlyName = (s: Sign | undefined): boolean => s === undefined || s === 'name' || s === 'person';
export type Row = 'data' | 'proven' | 'open' | 'likely' | 'maybe';

export interface Found {
  /**
   * `proven`: it says so and the numbers fit. `open`: it says so and they do not. Without a word, by the numbers alone:
   * `likely` a total, or `maybe` one and more likely a row like any other.
   */
  rows: Row[];
  /** 1 for each row that a proven total adds up. It is none itself, whatever its number. */
  parts: Uint8Array;
}

const DATA = 0;
const SIGNED = 1;
const OUT = 2;
type Three = [Float64Array, Float64Array, Float64Array];
const at = (of: Float64Array | Uint32Array, i: number): number => of[i] ?? 0;

export function sumsIn(o: {
  columns: readonly Figures[];
  count: number;
  sign: (i: number) => Sign | undefined;
  /** The row leaves out what most others name. */
  isBare: (i: number) => boolean;
  /** One row says less than another, so of two with the same numbers it is the total. */
  isLess: (a: number, b: number) => boolean;
}): Found {
  const { count } = o;
  const columns = o.columns
    .map((c) => new Numbers(c))
    .filter((c) => !c.isIndex)
    .slice(0, MOST_COLUMNS);
  const rows: Row[] = Array.from({ length: count }, () => 'data');
  const signs = Array.from({ length: count }, (_, i) => o.sign(i));
  const state = new Uint8Array(count);
  signs.forEach((s, i) => {
    // A name with the word in it is a row like others until its numbers say something else.
    if (!isOnlyName(s)) [state[i], rows[i]] = [SIGNED, 'open'];
  });
  const isSettled = new Uint8Array(count);
  if (columns.length === 0) return { rows, parts: isSettled };
  let steps = 0;

  /** The second column says something new only when it is no multiple of the first. */
  const pairs = new Map<string, boolean>();
  const areApart = (a: number, b: number): boolean => {
    const key = `${Math.min(a, b)}:${Math.max(a, b)}`;
    const known = pairs.get(key);
    if (known !== undefined) return known;
    const [x, y] = [columns[a], columns[b]];
    let [ratio, isApart] = [NaN, false];
    for (let i = 0; i < count && !isApart; i++) {
      const [p, q] = [x?.at(i) ?? NaN, y?.at(i) ?? NaN];
      if (Number.isNaN(p) || Number.isNaN(q) || (p === 0 && q === 0)) continue;
      if (Number.isNaN(ratio)) ratio = p / q;
      isApart = !(Math.abs(p - ratio * q) <= 1e-6 * Math.abs(p));
    }
    pairs.set(key, isApart);
    return isApart;
  };
  /** The chance of all these columns together, by the two that say the most. */
  const chances = new Float64Array(columns.length);
  const chanceOf = (i: number, of: readonly number[]): number => {
    let first = -1;
    for (const k of of) {
      const c = columns[k] as Numbers;
      chances[k] = c.chance(c.at(i));
      if (first < 0 || at(chances, k) < at(chances, first)) first = k;
    }
    if (first < 0) return 1;
    let second = -1;
    for (const k of of)
      if (k !== first && (second < 0 || at(chances, k) < at(chances, second)) && areApart(first, k))
        second = k;
    return at(chances, first) * (second < 0 ? 1 : at(chances, second));
  };
  const filled = (i: number): number[] => {
    const all: number[] = [];
    for (let k = 0; k < columns.length; k++) {
      const v = (columns[k] as Numbers).at(i);
      if (!Number.isNaN(v) && v !== 0) all.push(k);
    }
    return all;
  };

  // Every row of a table is tried in both directions, so these are made once.
  const [own, sums, sizes] = [0, 1, 2].map(() => new Float64Array(columns.length)) as Three;
  const parts = new Uint32Array(columns.length);
  /** The rows from here on in one direction that add up to this one, best match first. */
  const scan = (i: number, way: 1 | -1, least: number): Match | null => {
    let [canEnd, isNothing] = [true, true];
    for (let k = 0; k < columns.length; k++) {
      const c = columns[k] as Numbers;
      const v = c.at(i);
      own[k] = v;
      sums[k] = sizes[k] = parts[k] = 0;
      if (Number.isNaN(v)) continue;
      if (c.isSigned) canEnd = false;
      if (v !== 0) isNothing = false;
    }
    if (isNothing) return null;
    let best: Match | null = null;
    let rowsSeen = 0;
    for (let j = i + way; j >= 0 && j < count; j += way) {
      if (state[j] !== DATA) continue;
      if (++steps > MOST_STEPS || (!canEnd && rowsSeen >= WINDOW)) break;
      rowsSeen++;
      let isOver = true;
      let off = 0;
      let isAny = false;
      for (let k = 0; k < columns.length; k++) {
        const c = columns[k] as Numbers;
        const v = c.at(j);
        if (!Number.isNaN(v) && v !== 0) {
          sums[k] = at(sums, k) + v;
          sizes[k] = at(sizes, k) + Math.abs(v);
          parts[k] = at(parts, k) + 1;
        }
        const mine = at(own, k);
        if (Number.isNaN(mine)) continue;
        const sum = at(sums, k);
        const fits = c.isSame(sum, mine, at(sizes, k));
        if (!fits) off++;
        else if (mine !== 0 && at(parts, k) >= least) isAny = true;
        if (!(sum > mine) || fits) isOver = false;
      }
      if (isAny && (best === null || off < best.off || (off === best.off && best.rows < 2))) {
        const same = columns.flatMap((c, k) => {
          const mine = at(own, k);
          const isPart = mine !== 0 && at(parts, k) >= least;
          return isPart && c.isSame(at(sums, k), mine, at(sizes, k)) ? [k] : [];
        });
        best = {
          from: Math.min(i + way, j),
          to: Math.max(i + way, j),
          rows: rowsSeen,
          same,
          off,
          chance: chanceOf(i, same),
        };
      }
      if ((best?.off === 0 && best.rows > 1) || (canEnd && isOver)) break;
    }
    return best;
  };
  /** Whether a row is the sum of all the others. */
  const wholes = (): ((i: number, isRough?: boolean) => Match | null) => {
    const all = columns.map((c) => {
      let [sum, size, parts, active] = [0, 0, 0, 0];
      for (let i = 0; i < count; i++) {
        if (state[i] !== DATA) continue;
        active++;
        const v = c.at(i);
        if (Number.isNaN(v) || v === 0) continue;
        [sum, size, parts] = [sum + v, size + Math.abs(v), parts + 1];
      }
      return { sum, size, parts, active };
    });
    return (i, isRough = false) => {
      const isPart = state[i] === DATA;
      let off = 0;
      const same: number[] = [];
      columns.forEach((c, k) => {
        const v = c.at(i);
        const t = all[k];
        if (Number.isNaN(v) || t === undefined) return;
        const [sum, others] = [t.sum - (isPart ? v : 0), t.active - (isPart ? 1 : 0)];
        if (!(isRough ? c.isAbout(sum, v, others) : c.isSame(sum, v, t.size))) off++;
        else if (v !== 0 && t.parts - (isPart ? 1 : 0) >= 2) same.push(k);
      });
      const active = (all[0]?.active ?? 0) - (isPart ? 1 : 0);
      return same.length === 0
        ? null
        : {
            ...{ from: 0, to: count - 1, rows: active, same, off, isRough },
            chance:
              chanceOf(i, same) * (isRough ? (2 * roundedBy(active) + 1) ** Math.min(2, same.length) : 1),
          };
    };
  };
  const better = (...all: (Match | null)[]): Match | null =>
    all.reduce(
      (a, b) =>
        a === null || (b !== null && (b.off < a.off || (b.off === a.off && a.rows < 2 && b.rows > 1)))
          ? b
          : a,
      null,
    );

  const runs: { at: number; from: number; to: number; way: number }[] = [];

  /**
   * Whether the rows that a total adds up go to the end of the table or to the next total. A run that stops among other
   * rows can fit by chance, and then one of its rows can still be a total.
   */
  const isGroup = (m: Match, i: number): boolean => {
    const end = m.from > i ? m.to + 1 : m.to < i ? m.from - 1 : -1;
    return end < 0 || end >= count || state[end] !== DATA;
  };

  /** Says of the rows with a sign whether their numbers fit. True when one more was proven. */
  const judgeSigned = (): boolean => {
    let isNew = false;
    const whole = wholes();
    const isFigure = figures(columns, state, count);
    for (let i = 0; i < count; i++) {
      const sign = signs[i];
      if (sign === undefined || rows[i] === 'proven') continue;
      if (sign === 'figure' || sign === 'person') {
        if (!isFigure(i)) continue;
        [rows[i], state[i], isNew] = [sign === 'figure' ? 'proven' : 'likely', OUT, true];
        continue;
      }
      const m = better(scan(i, -1, 1), scan(i, 1, 1), whole(i));
      if (m === null || !isProof(sign, m)) {
        if (sign === 'name' && m !== null && m.rows > 1 && rows[i] === 'data' && m.off === 0)
          rows[i] = 'maybe';
        continue;
      }
      [rows[i], state[i], isNew] = ['proven', OUT, true];
      if (m.off === 0 && m.rows > 1 && isGroup(m, i))
        for (let j = m.from; j <= m.to; j++) if (j !== i && state[j] === DATA) isSettled[j] = 1;
    }
    return isNew;
  };
  /** A chance is ruled out by how many numbers there are, or by the name. */
  const isProof = (sign: Sign, m: Match): boolean => {
    if (sign === 'formula') return true;
    // One row above with the same number can be chance, as with two shops that have one price.
    if (sign === 'sure') return m.rows > 1 || (m.off === 0 && m.same.length > 1);
    if (sign === 'part') return true;
    return m.rows > 1 && m.off === 0 && m.chance < 0.001;
  };

  /** The rows without a sign that the numbers give away. */
  const judgePlain = (): boolean => {
    const whole = wholes();
    const active: number[] = [];
    for (let i = 0; i < count; i++) if (state[i] === DATA) active.push(i);
    const width = columns.length;
    const hits: { i: number; m: Match; way: number }[] = [];
    for (const i of active) {
      if (isSettled[i] === 1) continue;
      const [up, down] = [scan(i, -1, 2), scan(i, 1, 2)];
      let m = better(up, down, whole(i));
      const isEdge = i === active[0] || i === active.at(-1);
      if (m === null && isEdge) m = whole(i, true);
      const way = m === up ? -1 : m === down ? 1 : isEdge ? (i === active[0] ? 1 : -1) : 0;
      if (m !== null) hits.push({ i, m, way });
    }
    const full = hits.filter(({ m }) => m.off === 0);
    const expected = (): number =>
      active.reduce((n, i) => (isSettled[i] === 1 ? n : n + 2 * chanceOf(i, filled(i))), 0);
    const isSystem = full.length > 1 && isMore(full.length, expected());
    const [first, last] = [active[0], active.at(-1)];
    let isNew = false;
    for (const { i, m, way } of hits) {
      const isEdge = (i === first || i === last) && m.rows >= active.length - 1;
      const own = 2 * active.length * m.chance * (m.off > 0 ? width : 1);
      const isTold =
        m.isRough === true
          ? m.off === 0 && 2 * m.chance < RISK
          : m.off === 0
            ? isSystem || isEdge || o.isBare(i) || own < RISK
            : own < RISK && m.off <= m.same.length * 2;
      if (!isTold) continue;
      const isLikely =
        (m.off === 0 && (isSystem || o.isBare(i))) || (isEdge ? 2 * m.chance * width : own) < LIKELY;
      [rows[i], state[i], isNew] = [isLikely ? 'likely' : 'maybe', OUT, true];
      runs.push({ at: i, from: m.from, to: m.to, way });
    }
    return isNew;
  };

  /** Once some rows are totals, a part of one row has one too, which is only the same row again. */
  const judgeSingles = (): boolean => {
    const isCovered = new Uint8Array(count);
    for (const r of runs) if (r.way !== 0) for (let j = r.from; j <= r.to; j++) isCovered[j] = 1;
    const ways = runs.reduce((n, r) => n + r.way, 0);
    const open: number[] = [];
    for (let i = 0; i < count; i++) if (state[i] === DATA && isCovered[i] === 0) open.push(i);
    const isTwin = (a: number, b: number): boolean => {
      const all = filled(a);
      return (
        all.length > 0 &&
        columns.every((c) => {
          const [x, y] = [c.at(a), c.at(b)];
          return (Number.isNaN(x) && Number.isNaN(y)) || c.isSame(x, y, Math.abs(x));
        })
      );
    };
    const twins = open.flatMap((i, k) => {
      const next = open[k + 1];
      return next !== undefined && isTwin(i, next) ? [[i, next] as const] : [];
    });
    if (twins.length === 0) return false;
    const chance = twins.reduce((p, [i]) => p * chanceOf(i, filled(i)), 1);
    const totalOf = (a: number, b: number): number =>
      ways === 0 ? (o.isLess(b, a) ? b : a) : ways > 0 ? a : b;
    // Groups of one row each, and perhaps a total of all.
    const isAll =
      twins.length > 1 &&
      twins.length * 2 >= open.length - 1 &&
      chance < RISK / 10 &&
      (twins.every(([a, b]) => o.isLess(a, b)) || twins.every(([a, b]) => o.isLess(b, a)));
    let isNew = false;
    for (const [a, b] of twins) {
      const total = totalOf(a, b);
      if (runs.length === 0 && !isAll && !(o.isBare(total) && 2 * open.length * chance < RISK)) continue;
      if (state[total] !== DATA) continue;
      [rows[total], state[total], isNew] = ['likely', OUT, true];
    }
    return isNew;
  };

  // A total of one row says itself only once the others are known, and the total of all only after it.
  for (let round = 0; round < MOST_LEVELS; round++) {
    for (let level = 0; level < MOST_LEVELS; level++) {
      const isNew = judgeSigned();
      if (!judgePlain() && !isNew) break;
    }
    if (!judgeSingles()) break;
  }
  return { rows, parts: isSettled };
}

/** Whether so many are more than chance gives, when it gives `expected` in the middle. */
function isMore(found: number, expected: number): boolean {
  if (found > 40) return found > expected + 5 * Math.sqrt(expected);
  let [term, below] = [Math.exp(-expected), 0];
  for (let k = 0; k < found; k++) {
    below += term;
    term *= expected / (k + 1);
  }
  return 1 - below < RISK;
}

/** So many rows with a name such as Max are looked at. */
const MOST_FIGURES = 200;
/** Whether a row is the average, the count, the lowest or the highest of the other rows of data. */
function figures(columns: readonly Numbers[], state: Uint8Array, count: number): (i: number) => boolean {
  let left = MOST_FIGURES;
  return (at) =>
    left-- > 0 &&
    columns.some((c) => {
      const own = c.at(at);
      if (Number.isNaN(own)) return false;
      let [sum, n, least, most] = [0, 0, Infinity, -Infinity];
      for (let i = 0; i < count; i++) {
        const v = c.at(i);
        if (state[i] !== DATA || i === at || Number.isNaN(v)) continue;
        [sum, n, least, most] = [sum + v, n + 1, Math.min(least, v), Math.max(most, v)];
      }
      return n > 1 && (c.isMean(own, sum / n) || own === least || own === most || c.isCount(own, n));
    });
}
