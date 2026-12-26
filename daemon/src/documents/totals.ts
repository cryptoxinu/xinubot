import type { Column } from './columns.ts';
import { type Beside, Fits, type Names, halfOf, isSum } from './fits.ts';
import { monthOf } from './dates.ts';
import type { Grid } from './grid.ts';
import type { Range } from './refs.ts';
import { type Figures, type Row, type Sign, sumsIn } from './sums.ts';
import { addsOwnColumn } from './xlsx/formula.ts';

/** Any of these somewhere in a text, so that most texts are not looked at twice. */
const MAYBE_WORD =
  /tot[aàe]|totaux|sum|som[am]|gesamt|ergebnis|razem|ogółem|итог|всего|сумма|[計计總总]|總和|合|합계|소계|총계|^\s*계\s*$|[∑Σ]|av(?:g|er)|m(?:ean|edian|[ei]tt?el|oyen|[íi]n|ax|edia|édia)|schnitt|count|anzahl|nombre|lowest|highest|std/iu;
const TOTAL =
  /^(?:(?:sub|grand)?totals?|(?:sub)?tota(?:le[sn]?|li|is|ux|al|lt)|(?:zwischen|gesamt|end|teil|haupt)?summen?|summa|gesamt|insgesamt|(?:zwischen|gesamt|end|teil)?ergebnis|gesamt(?:betrag|wert|zahl|kosten|umsatz|preis|menge)|sums?|suma|soma|somma|razem|ogółem|итого|всего|сумма|итог)$/u;
/** Also the name of a place. */
const HALF_TOTAL = /^(?:somme|gesamt\p{L}{3,})$/u;
const EASTERN = /^(.{0,40}?)[\s・:：]*(?:合計|小計|総計|總計|总计|合计|小计|总和|總和|계|합계|소계|총계)$/u;
/** Figures over a column that are no sum of it. */
const FIGURES =
  /^(?:averages?|avg|mean|median|durchschnitt|mittelwert|mittel|schnitt|moyenne|mediane?|promedio|gemiddelde|minimum|maximum|lowest|highest|std|stdev|stddev|count)$/u;
/** The same, and names of people or of other things. */
const HALF_FIGURES = /^(?:min|max|media|média|nombre|anzahl)$/u;
/** Words beside a total that name no thing of their own: how, of what kind and of when it is. */
const BESIDE = new Set(
  (
    'grand sub sous overall general générale général generale geral global globale complessivo net nett netto brutto ' +
    'gross cumulative all year years month months quarter week day annual yearly monthly jahr jahre monat quartal ' +
    'woche tag année an mois trimestre año mes anno mese ano mês ytd fy ' +
    'revenue revenues sales cost costs amount amounts expense expenses income profit loss gain asset assets liability ' +
    'liabilities equity operating current fixed other noncurrent non tax taxes budget spending receipts payments ' +
    'hours units quantity qty count number price value balance due paid debit credit and of the for per in ' +
    'kosten ausgaben einnahmen umsatz umsätze betrag erlöse aufwand aufwendungen erträge aktiva passiva menge anzahl ' +
    'und der die das für aller alle pro ' +
    'charges produits ventes recettes dépenses montant quantité de des du et la le les ' +
    'ventas gastos ingresos importe costes costos cantidad del y los las ' +
    'vendite costi ricavi spese importo quantità di dei della delle e ' +
    'vendas custos receitas despesas valor quantidade do da dos das ' +
    'eur usd gbp chf jpy cad aud'
  ).split(' '),
);
const MOST_WORDS = 8;

const wordsOf = (text: string): string[] =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '');
const isBeside = (word: string): boolean =>
  BESIDE.has(word) || /^(?:\d+|q[1-4]|h[12]|[1-4]q)$/.test(word) || monthOf(word) > 0;

/** What a text says of its row. `of`: the words beside the total, as in `North Total`. */
export interface Named {
  isSure: boolean;
  of: string;
  figure?: true;
}
export function signOf(text: string): Named | null {
  if (text.length > 120 || !MAYBE_WORD.test(text)) return null;
  if (/^\s*[∑Σ]\s*$/u.test(text)) return { isSure: true, of: '' };
  const eastern = EASTERN.exec(text.normalize('NFKC').trim());
  if (eastern !== null) return { isSure: eastern[1] === '', of: wordsOf(eastern[1] ?? '').join(' ') };
  // `Total -- Receipts` and `Receipts: total`: what stands apart from the word is what was added up, and no name.
  const apart = text.split(/\s*(?:--+|[–—:])\s*|\s+-\s+/).filter((part) => part !== '');
  const [head = '', tail = ''] = [apart[0], apart.at(-1)];
  if (apart.length > 1) {
    const sure = [signOf(head), signOf(tail)].find((s) => s?.isSure === true);
    if (sure != null) return { ...sure, of: '' };
  }
  // `Sub-total` is one word in two, and `Tot.` one that is cut.
  const words = wordsOf(text.replace(/\b(sub|sous)[\s-]+(?=tota)/iu, 'sub').replace(/^tot\.?$/iu, 'total'));
  if (words.length === 0 || words.length > MOST_WORDS) return null;
  if (words.every((w) => FIGURES.test(w) || HALF_FIGURES.test(w) || isBeside(w))) {
    if (words.some((w) => FIGURES.test(w))) return { isSure: true, of: '', figure: true };
    if (words.some((w) => HALF_FIGURES.test(w))) return { isSure: false, of: '', figure: true };
  }
  const isTotal = (w: string): boolean => TOTAL.test(w) || w === 'subtotaux';
  const own = words.filter((w) => isTotal(w) || !isBeside(w));
  const [first = '', last = ''] = [own[0], own.at(-1)];
  if (isTotal(first) || isTotal(last)) {
    const of = own.filter((w) => !isTotal(w));
    return { isSure: of.length === 0, of: of.join(' ') };
  }
  return HALF_TOTAL.test(first) || HALF_TOTAL.test(last) ? { isSure: false, of: '' } : null;
}

export interface Totals {
  /** Rows that say that they are a total or another figure over the column, and whose numbers show it. */
  proven: number[];
  /** Rows that are more likely a total than not: by their name without a proof, or by their numbers without a name. */
  likely: number[];
  /** Rows whose numbers fit, though it is more likely chance. */
  maybe: number[];
  /** Rows with such a word in a longer name that are the sum of nothing. */
  named: number[];
  /**
   * Rows of a kind that comes again and again beside others, as `Total income` or `World`, with the column that names
   * it. Whoever asks for one kind, or for each kind apart, adds up nothing twice.
   */
  kinds: number[];
  /** The columns, from 0, in which a row says what it is. */
  signs: Map<number, number[]>;
  /** Whether a row looks like a total by its words or by a name that is missing, and not by its numbers alone. */
  isSaid: (at: number) => boolean;
  /**
   * The rows that can be the sum of others of their group, and whether that is likely. The groups are those of an answer.
   * `columns`: whose numbers are asked for, from 0; without them those of all.
   */
  among: (groups: readonly (readonly number[])[], columns?: readonly number[]) => Map<number, boolean>;
  /** The rows of these groups that equal some rows right above or below them there, whatever they are called. */
  beside: (groups: readonly (readonly number[])[], columns?: readonly number[]) => Map<number, Beside>;
  /** The rows that are called as a whole is: `World`, `All regions`. */
  wide: () => readonly number[];
  /** What tells a row from the others, null when it has no name. */
  nameOf: (at: number) => string | null;
}
const NONE: Totals = {
  ...{ proven: [], likely: [], maybe: [], named: [], kinds: [], signs: new Map() },
  ...{ isSaid: () => false, among: () => new Map(), beside: () => new Map() },
  ...{ wide: () => [], nameOf: () => null },
};

export interface TotalsOf {
  grid: Grid;
  range: Range;
  /** The rows of data by their place in the grid. */
  rows: readonly number[];
  names: readonly string[];
  column: (i: number) => Column;
  /** The question counts every total, so nobody has to search for rows that could be one. */
  isKept?: boolean;
}

/** From so many rows of one name on it can be a kind of row. */
const OFTEN = 3;

/**
 * The rows that are totals, wherever they stand (L45, rule 6): by a word in any of their texts, by a formula over their
 * own column, or by their numbers alone, whatever they are called. The numbers prove what a name says; without a name
 * they only make it likely.
 */
export function totalsOf(t: TotalsOf): Totals {
  const { grid, rows } = t;
  if (rows.length < 2) return NONE;
  const { signs, columns: where, isBare, isLess } = signsIn(t);
  const numbers = t.names
    .map((_, i) => t.column(i))
    .filter((c) => c.info.type === 'number' || c.info.type === 'mixed');
  const figures = numbers.map((c) => figuresOf(grid, rows, c));
  const found = sumsIn({ columns: figures, count: rows.length, sign: (i) => signs.get(i), isBare, isLess });
  const kinds = new Set<number>();
  sameName(t, signs, where, found.rows, kinds);
  const isSigned = new Set(where.keys());
  if (found.rows.every((r) => r === 'data')) sameKind(t, figures, found.rows, where, kinds);
  type Search = ReturnType<typeof namesIn> & { fits: Fits };
  let known: Search | null = null;
  const search = (): Search => {
    if (known !== null) return known;
    const own = namesIn(t, figures, numbers);
    return (known = { ...own, fits: new Fits({ ...own, columns: figures, parts: found.parts }) });
  };
  if (t.isKept !== true) strict(search().fits, found.rows, search().names, where);
  let places: Map<number, number> | null = null;
  const placeOf = (at: number): number => (places ??= new Map(rows.map((r, i) => [r, i]))).get(at) ?? -1;
  const inPlaces = (groups: readonly (readonly number[])[]): Int32Array[] =>
    groups.map((g) => Int32Array.from(new Set(g.map(placeOf).filter((i) => i >= 0))).sort());
  /** The columns of an answer among those of numbers. */
  const asked = (columns?: readonly number[]): number[] | undefined =>
    columns?.flatMap((c) => {
      const k = numbers.findIndex((n) => n.column === t.range.left + c);
      return k < 0 ? [] : [k];
    });
  const of = (...all: Row[]): number[] =>
    found.rows.flatMap((r, i) => (all.includes(r) ? [rows[i] ?? 0] : []));
  return {
    ...{ proven: of('proven'), likely: of('open', 'likely'), maybe: of('maybe') },
    named: [...signs]
      .filter(([i, s]) => s === 'name' && where.has(i) && found.rows[i] === 'data')
      .map(([i]) => rows[i] ?? 0),
    kinds: [...kinds].map((i) => rows[i] ?? 0),
    signs: new Map([...where].map(([i, columns]) => [rows[i] ?? 0, columns])),
    isSaid: (at) => isSigned.has(placeOf(at)) || search().fits.isSaid(placeOf(at)),
    among: (groups, columns) =>
      new Map(
        [...search().fits.in(inPlaces(groups), asked(columns))].map(([i, hit]) => [
          rows[i] ?? 0,
          hit.isLikely,
        ]),
      ),
    beside: (groups, columns) =>
      new Map(
        [...search().fits.beside(inPlaces(groups), asked(columns))].map(([i, b]) => [
          rows[i] ?? 0,
          { ...b, parts: b.parts.map((p) => rows[p] ?? 0) },
        ]),
      ),
    wide: () => rows.filter((_, i) => search().isWide(i)),
    nameOf: (at) => {
      const i = placeOf(at);
      const { names, isWide } = search();
      const own = names.filter((n) => n.isName && (n.ids[i] ?? -1) >= 0);
      const texts = own.map((n) => ({ text: n.texts[n.ids[i] ?? -1] ?? '', count: n.texts.length }));
      const wide = isWide(i) ? texts.find(({ text }) => WIDE.test(text.trim())) : undefined;
      // The column with the most different names tells the rows apart.
      return (wide ?? texts.sort((a, b) => b.count - a.count)[0])?.text.trim() ?? null;
    },
  };
}

/** Words that name a whole, though a brand or a place can have one of them too. */
const WIDE =
  /^(?:(?:over)?all|alle[sr]?|world(?:wide)?|welt(?:weit)?|global|company|firma|everything|everyone|altogether|combined|together|whole|entire|zusammen|ensemble|tous|toutes|tout|todos?|todas?|tutti|tutte|tutto)(?:\s.*)?$|^in all$/iu;

/** `Company` alone, and not `Company A`. */
const isBareWide = (text: string): boolean => WIDE.test(text) && !/\s/.test(text);

interface NamesOf extends Names {
  /** From 0. */
  column: number;
  /** By their numbers. */
  texts: readonly string[];
}
/** What stands in the columns that name the rows, as numbers. */
function namesIn(
  { grid, rows, range, names, column }: TotalsOf,
  figures: readonly Figures[],
  numbers: readonly Column[],
): { names: NamesOf[]; isWide: (row: number) => boolean } {
  const all: NamesOf[] = [];
  const wide = new Set<number>();
  for (let i = 0; i < names.length; i++) {
    const c = column(i);
    const { type } = c.info;
    const of = figures[numbers.indexOf(c)];
    // A year is written as a number and says which rows belong together.
    if (type === 'empty' || type === 'percent' || (type === 'number' && !isYears(of))) continue;
    const isDay = type === 'date' || type === 'datetime';
    const known = new Map<string, number>();
    const [ids, texts]: [Int32Array, string[]] = [new Int32Array(rows.length).fill(-1), []];
    let filled = 0;
    rows.forEach((at, k) => {
      const cell = grid.findIn(at, range.left + i);
      const text =
        type === 'number' ? String(of?.values[k] ?? '') : isDay ? c.value(cell).text : grid.textOf(cell);
      if (text === null || text === '' || text === 'NaN') return;
      let id = known.get(text);
      if (id === undefined) {
        known.set(text, (id = known.size));
        texts.push(text);
      }
      ids[k] = id;
      filled++;
    });
    if (filled === 0) continue;
    const isWide = texts.map((text) => WIDE.test(text.trim()));
    const longer = isWide.filter((is, id) => is && !isBareWide(texts[id]?.trim() ?? '')).length;
    // Where half of the names begin so, as `Company A` and `Company B`, that says nothing of one of them.
    const isCommon = longer > 1 && longer * 2 >= texts.length;
    if (isWide.includes(true))
      ids.forEach((id, k) => {
        if (isWide[id] === true && (!isCommon || isBareWide(texts[id]?.trim() ?? ''))) wide.add(k);
      });
    all.push({
      column: i,
      ...{ ids, texts },
      isMost: filled * 2 >= rows.length,
      isName: type === 'text' || type === 'mixed',
    });
  }
  return { names: all, isWide: (row) => wide.has(row) };
}
const isYears = (of: Figures | undefined): boolean =>
  of !== undefined && of.places === 0 && of.values.every((v) => Number.isNaN(v) || (v >= 1900 && v <= 2100));

/** Adds the rows of the whole table that can be a sum, whatever chance says of them. */
function strict(fits: Fits, found: Row[], names: readonly NamesOf[], where: Map<number, number[]>): void {
  const all = Int32Array.from(found.keys());
  const without = (...kinds: Row[]): Int32Array =>
    found.some((r) => kinds.includes(r)) ? all.filter((i) => !kinds.includes(found[i] ?? 'data')) : all;
  // One that was taken for a total can be none, and then it is a part of another.
  const ways = new Map(
    [
      without('proven'),
      without('proven', 'open', 'likely'),
      without('proven', 'open', 'likely', 'maybe'),
    ].map((rows) => [rows.length, rows]),
  );
  const hits = new Map<number, boolean>();
  for (const rows of ways.values())
    for (const [i, { isLikely }] of fits.in([rows])) hits.set(i, isLikely || hits.get(i) === true);
  if (hits.size === 0) return;
  // `All industries` in eight of nine years is the same in the ninth, whatever else hides it there.
  for (const { ids, isName } of names) {
    if (!isName) continue;
    const byName = new Map<number, number[]>();
    for (const i of hits.keys()) {
      const id = ids[i] ?? -1;
      if (id >= 0) byName.set(id, [...(byName.get(id) ?? []), i]);
    }
    const counts = new Map<number, number>();
    for (const id of ids) if (byName.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
    const same = new Map(
      [...byName].filter(([id, own]) => own.length > 1 && own.length * 2 > (counts.get(id) ?? 0)),
    );
    ids.forEach((id, i) => {
      const own = same.get(id);
      if (own !== undefined && !hits.has(i))
        hits.set(
          i,
          own.every((k) => hits.get(k)),
        );
    });
  }
  for (const [i, isLikely] of hits)
    if (found[i] === 'data' || (found[i] === 'maybe' && isLikely)) found[i] = isLikely ? 'likely' : 'maybe';
  // The names that only such rows have, so that a question can ask for one by its name.
  for (const { ids, column, isName } of names) {
    if (!isName) continue;
    const isShared = new Set(ids.filter((_, i) => found[i] === 'data'));
    for (const i of hits.keys()) {
      const id = ids[i] ?? -1;
      if (found[i] === 'data' || id < 0 || isShared.has(id) || where.get(i)?.includes(column) === true)
        continue;
      where.set(i, [...(where.get(i) ?? []), column]);
    }
  }
}

function figuresOf(grid: Grid, rows: readonly number[], c: Column): Figures {
  const values = new Float64Array(rows.length).fill(NaN);
  let places = 0;
  rows.forEach((at, i) => {
    const cell = grid.findIn(at, c.column);
    // A sum that the app stored before its cells changed is a total all the same.
    let text = grid.differs.size === 0 ? undefined : grid.differs.get(cell);
    if (text === undefined) {
      const v = c.value(cell);
      if (v.kind !== 'number') return;
      text = v.text;
    }
    values[i] = Number(text);
    const dot = text.indexOf('.');
    if (dot >= 0) places = Math.max(places, text.length - dot - 1);
  });
  return { values, places };
}

/**
 * Rows of one name are of one kind. Where the numbers show most of them to be totals, so are the others, and a name that
 * comes again and again without a proof is a row like any other: `Total income` beside `Sales`.
 */
function sameName(
  { grid, rows, range }: TotalsOf,
  signs: ReadonlyMap<number, Sign>,
  where: Map<number, number[]>,
  found: Row[],
  kinds: Set<number>,
): void {
  const byName = new Map<string, number[]>();
  const nameOf = (i: number, column: number): string | null => {
    const text = grid.textOf(grid.findIn(rows[i] ?? 0, range.left + column));
    return text === null || text.length > 120 ? null : `${column}:${wordsOf(text).join(' ')}`;
  };
  for (const [i, columns] of where)
    for (const column of columns) {
      const name = nameOf(i, column);
      if (name !== null) byName.set(name, [...(byName.get(name) ?? []), i]);
    }
  for (const all of byName.values()) {
    if (all.length < OFTEN || !all.every((i) => signs.get(i) === 'sure' || signs.get(i) === 'part')) continue;
    const proven = all.filter((i) => found[i] === 'proven').length;
    if (proven * 2 >= all.length) continue;
    // A word that stands in every row tells none of them from the others.
    if (all.length === rows.length && proven === 0) {
      found.fill('data');
      where.clear();
      return;
    }
    for (const i of all) {
      found[i] = 'maybe';
      kinds.add(i);
    }
  }
  // Rows without such a word: a name that only totals have.
  const plain = found.flatMap((r, i) => (r === 'likely' && !where.has(i) ? [i] : []));
  if (plain.length < 2) return;
  const width = range.right - range.left + 1;
  for (let column = 0; column < width; column++) {
    const seen = new Map<string, number>();
    for (const i of plain) {
      const name = nameOf(i, column);
      if (name !== null) seen.set(name, (seen.get(name) ?? 0) + 1);
    }
    const [top] = [...seen].sort((a, b) => b[1] - a[1]);
    if (top === undefined || top[1] < 2) continue;
    const all = rows.flatMap((_, i) => (nameOf(i, column) === top[0] ? [i] : []));
    if (top[1] * 2 < all.length) continue;
    for (const i of all) if (found[i] === 'data') found[i] = 'likely';
  }
}

/** So many different names in a column still are kinds and no names of their own. */
const MOST_KINDS = 300;
/** `World` beside the parts of the world, in each month: one kind of row that is the sum of all others together. */
function sameKind(
  { grid, rows, range, names }: TotalsOf,
  numbers: readonly Figures[],
  found: Row[],
  where: Map<number, number[]>,
  kinds: Set<number>,
): void {
  if (rows.length < 2 * OFTEN || numbers.length === 0) return;
  const halves = numbers.map(halfOf);
  /** Whether each of these rows is the sum of the others that have its value in some other column, as its year. */
  const isEach = (own: readonly number[], of: number): boolean =>
    names.some((_, key) => {
      if (key === of) return false;
      const keyOf = (i: number): string => grid.shown(grid.findIn(rows[i] ?? 0, range.left + key));
      const left = new Map(own.map((i) => [keyOf(i), i]));
      if (left.size !== own.length || left.has('')) return false;
      const totals = new Set(own);
      return numbers.some(({ values }, c) => {
        const sums = new Map<string, { sum: number; size: number; parts: number }>();
        rows.forEach((_, i) => {
          const v = values[i] || 0;
          if (totals.has(i) || v === 0) return;
          const s = sums.get(keyOf(i)) ?? { sum: 0, size: 0, parts: 0 };
          sums.set(keyOf(i), { sum: s.sum + v, size: s.size + Math.abs(v), parts: s.parts + 1 });
        });
        return [...left].every(([k, i]) => {
          const v = values[i] ?? NaN;
          const s = sums.get(k) ?? { sum: 0, size: 0, parts: 0 };
          return isSum(s.sum, v, s.parts, halves[c] ?? 0, Math.max(1, s.size));
        });
      });
    });
  for (let column = 0; column < names.length; column++) {
    const byKind = new Map<string, number[]>();
    for (let i = 0; i < rows.length && byKind.size <= MOST_KINDS; i++) {
      const text = grid.textOf(grid.findIn(rows[i] ?? 0, range.left + column));
      if (text === null) continue;
      const own = byKind.get(text);
      if (own === undefined) byKind.set(text, [i]);
      else own.push(i);
    }
    if (byKind.size < OFTEN || byKind.size > MOST_KINDS || byKind.size * 1.2 > rows.length) continue;
    // The parts and their sum, each as one row of a small table.
    const all = [...byKind.values()];
    const sums = numbers.map(({ values, places }) =>
      all.map((own) => {
        let [sum, isAny] = [0, false];
        for (const i of own) {
          const v = values[i] ?? NaN;
          if (Number.isNaN(v)) continue;
          sum += v;
          isAny = true;
        }
        return isAny ? sum.toFixed(Math.min(places, 6)) : null;
      }),
    );
    const whole = sums.map((s) => s.reduce((n, v) => n + Number(v ?? 0), 0));
    const fits = (k: number): boolean => {
      // Each row was rounded by itself, the totals too.
      const same = sums.map((s, c) => {
        const [v, all] = [Number(s[k] ?? NaN), whole[c] ?? 0];
        return isSum(all - v, v, rows.length, halves[c] ?? 0, Math.abs(all));
      });
      return same.some(Boolean) && same.every((f, c) => f || s0(sums[c]?.[k]));
    };
    // Few parts can be as much as one of them by chance, so each of its rows has to be the sum of others too.
    const total = all.findIndex((own, k) => own.length > 1 && fits(k) && isEach(own, column));
    if (total < 0) continue;
    for (const i of all[total] ?? []) {
      found[i] = 'likely';
      where.set(i, [...(where.get(i) ?? []), column]);
      kinds.add(i);
    }
  }
}
const s0 = (v: string | null | undefined): boolean => v == null || Number(v) === 0;

/** What each row says of itself, by its place in the list of rows. */
function signsIn({ grid, rows, range, names }: TotalsOf): {
  signs: Map<number, Sign>;
  columns: Map<number, number[]>;
  isBare: (i: number) => boolean;
  isLess: (a: number, b: number) => boolean;
} {
  const known = new Map<string, { named: Named | null; isWord: boolean }>();
  const signs = new Map<number, Sign>();
  const columns = new Map<number, number[]>();
  const parts: { i: number; column: number; of: string }[] = [];
  const body = { ...range, top: grid.rowNumber(rows[0] ?? 0) };
  const width = range.right - range.left + 1;
  /** How many rows have a word in each column, and the first columns of each row as bits. */
  const worded = new Uint32Array(width);
  const has = new Uint32Array(rows.length);
  /** How many cells of each row hold something, and the first column that does. */
  const [filled, firsts] = [new Uint16Array(rows.length), new Uint16Array(rows.length)];
  rows.forEach((at, i) => {
    const [from, to] = grid.bounds(at);
    let sign: Sign | null = null;
    for (let cell = from; cell < to; cell++) {
      const column = grid.columnOf(cell);
      if (column < range.left || column > range.right) continue;
      const k = column - range.left;
      const formula = grid.formulas.size === 0 ? undefined : grid.formulas.get(cell);
      const adds =
        formula !== undefined &&
        addsOwnColumn(formula, {
          ...{ sheet: grid.name, row: grid.rowNumber(at), column, name: names[k] ?? '', body },
        });
      if (adds === true) sign = sign === 'sure' ? sign : 'formula';
      else if (adds === 'perhaps') sign ??= 'name';
      const text = grid.textOf(cell);
      if (text !== '') {
        if (filled[i] === 0) firsts[i] = k;
        filled[i] = (filled[i] ?? 0) + 1;
      }
      if (text === null) continue;
      let seen = known.get(text);
      if (seen === undefined) {
        seen = { named: signOf(text), isWord: /\p{L}/u.test(text) };
        if (known.size < 10_000) known.set(text, seen);
      }
      const { named, isWord } = seen;
      if (isWord) {
        worded[k] = (worded[k] ?? 0) + 1;
        if (k < 32) has[i] = (has[i] ?? 0) | (1 << k);
      }
      if (named === null) continue;
      columns.set(i, [...(columns.get(i) ?? []), k]);
      if (named.figure === true) {
        if (sign === null || sign === 'name') sign = named.isSure ? 'figure' : 'person';
      } else if (named.isSure) sign = 'sure';
      else {
        sign ??= 'name';
        if (named.of !== '') parts.push({ i, column, of: named.of });
      }
    }
    if (sign !== null) signs.set(i, sign);
  });
  ofParts({ grid, rows }, parts, signs);
  // Columns with a word in most rows. A row without it leaves out what the others name.
  let most = 0;
  worded.forEach((n, k) => (most |= k < 32 && n * 2 >= rows.length ? 1 << k : 0));
  const at = (all: Uint16Array, i: number): number => all[i] ?? 0;
  return {
    ...{ signs, columns, isBare: (i) => ((has[i] ?? 0) & most) !== most },
    // The name of a group stands before those of its rows.
    isLess: (a, b) =>
      at(filled, a) < at(filled, b) || (at(filled, a) === at(filled, b) && at(firsts, a) < at(firsts, b)),
  };
}
/** `North Total` is a total by its name where another row of the same column says `North`. */
function ofParts(
  { grid, rows }: Pick<TotalsOf, 'grid' | 'rows'>,
  parts: readonly { i: number; column: number; of: string }[],
  signs: Map<number, Sign>,
): void {
  const sought = new Map<string, number[]>();
  for (const { i, column, of } of parts) {
    const key = `${column}:${of}`;
    sought.set(key, [...(sought.get(key) ?? []), i]);
  }
  if (sought.size === 0) return;
  const columns = [...new Set(parts.map((p) => p.column))];
  rows.forEach((at) => {
    for (const column of columns) {
      const text = grid.textOf(grid.findIn(at, column));
      if (text === null || text.length > 120) continue;
      const key = `${column}:${wordsOf(text)
        .filter((w) => !isBeside(w))
        .join(' ')}`;
      for (const i of sought.get(key) ?? []) if (signs.get(i) !== 'formula') signs.set(i, 'part');
      sought.delete(key);
    }
  });
}
