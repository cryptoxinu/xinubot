import type { Column } from './columns.ts';
import { monthOf } from './dates.ts';
import { type Decimal, ZERO, add, format, isClose, magnitude, negate, parse, slackOf } from './decimal.ts';
import type { Grid } from './grid.ts';
import type { Range } from './refs.ts';
import { addsOwnColumn } from './xlsx/formula.ts';

/** Any of these somewhere in a text, so that most texts are not looked at twice. */
const MAYBE_WORD =
  /tot[aàe]|totaux|sum|som[am]|gesamt|ergebnis|razem|ogółem|итог|всего|сумма|[計计總总]|總和|合/iu;
const TOTAL =
  /^(?:(?:sub|grand)?totals?|(?:sub)?tota(?:le[sn]?|li|is|ux|al)|(?:zwischen|gesamt|end|teil|haupt)?summen?|gesamt|insgesamt|(?:zwischen|gesamt|end|teil)?ergebnis|gesamt(?:betrag|wert|zahl|kosten|umsatz|preis|menge)|sums?|suma|soma|somma|razem|ogółem|итого|всего|сумма|итог)$/u;
/** Also the name of a place. */
const HALF_TOTAL = /^(?:somme|gesamt\p{L}{3,})$/u;
const EASTERN = /^(.{0,40}?)[\s・:：]*(?:合計|小計|総計|總計|总计|合计|小计|总和|總和|계|합계|소계|총계)$/u;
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
export interface Sign {
  isSure: boolean;
  of: string;
}
export function signOf(text: string): Sign | null {
  if (text.length > 120 || !MAYBE_WORD.test(text)) return null;
  const eastern = EASTERN.exec(text.normalize('NFKC').trim());
  if (eastern !== null) return { isSure: eastern[1] === '', of: wordsOf(eastern[1] ?? '').join(' ') };
  // `Total -- Receipts` and `Receipts: total`: what stands apart from the word is what was added up, and no name.
  const apart = text.split(/\s*(?:--+|[–—:])\s*|\s+-\s+/).filter((part) => part !== '');
  const [head = '', tail = ''] = [apart[0], apart.at(-1)];
  if (apart.length > 1 && (signOf(head)?.isSure === true || signOf(tail)?.isSure === true))
    return { isSure: true, of: '' };
  // `Sub-total` is one word in two.
  const words = wordsOf(text.replace(/\b(sub|sous)[\s-]+(?=tota)/iu, 'sub'));
  if (words.length > MOST_WORDS) return null;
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
  /** Rows that the numbers show to be sums of others. */
  proven: number[];
  /** Rows that are called a total, or add up others, without a proof. */
  maybe: number[];
  /** Rows with such a word in a longer name that are the sum of nothing. */
  named: number[];
}
const NONE: Totals = { proven: [], maybe: [], named: [] };

/** `sure`: a total by its name. `formula`: it adds up its own column. `name`: the word in a longer name. */
type Kind = 'sure' | 'formula' | 'name' | 'bare' | 'last';
interface Candidate {
  kind: Kind;
  /** `North Total` below rows of `North`. */
  isOfPart: boolean;
}

interface Mark {
  sums: Decimal[];
  sizes: Decimal[];
  count: number;
}
/** How far a total reaches back, in totals before it; the beginning of the table is always looked at too. */
const MARKS = 24;
/** A part may also begin below a heading. So a total is tried against this many rows above it, one by one. */
const NEAR = 64;

/** Adds up the rows of data in one direction, and knows the sums since each total before. */
class Running {
  #now: Mark;
  readonly #start: Mark;
  #marks: Mark[] = [];
  /** The sums before each of the last rows. */
  #near: Mark[] = [];
  /** Whether a column went up by one from row to row so far. */
  readonly #isIndex: boolean[];
  readonly #last: (Decimal | null)[];

  constructor(columns: number) {
    const zeros = Array.from({ length: columns }, () => ZERO);
    this.#start = this.#now = { sums: zeros, sizes: zeros, count: 0 };
    this.#isIndex = zeros.map(() => true);
    this.#last = zeros.map(() => null);
  }
  add(values: readonly (Decimal | null)[]): void {
    const { sums, sizes, count } = this.#now;
    const next = { sums: [...sums], sizes: [...sizes], count: count + 1 };
    values.forEach((n, k) => {
      if (n === null) return;
      const last = this.#last[k] ?? null;
      if (last !== null && format(add(n, negate(last))) !== '1') this.#isIndex[k] = false;
      this.#last[k] = n;
      next.sums[k] = add(sums[k] ?? ZERO, n);
      next.sizes[k] = add(sizes[k] ?? ZERO, magnitude(n));
    });
    this.#near.push(this.#now);
    if (this.#near.length > 2 * NEAR) this.#near = this.#near.slice(-NEAR);
    this.#now = next;
  }
  get count(): number {
    return this.#now.count;
  }
  /** A total stands here, so another part begins. */
  mark(): void {
    if (this.#marks.at(-1)?.count === this.#now.count) return;
    this.#marks.push(this.#now);
    if (this.#marks.length > MARKS) this.#marks.shift();
  }
  /** 1, 2, 3, …: the numbers of the rows, of which the third is the sum of the others by chance. */
  #isNext(n: Decimal, k: number): boolean {
    const last = this.#last[k] ?? null;
    return this.#isIndex[k] === true && last !== null && format(add(n, negate(last))) === '1';
  }
  /** Which numbers of a row are the sums since one of the totals before. `isAnywhere`: or since any row close above. */
  match(values: readonly (Decimal | null)[], isAnywhere: boolean): Match | null {
    const whole = this.#best(values, [...this.#marks.toReversed(), this.#start]);
    if (whole !== null || !isAnywhere) return whole;
    const part = this.#best(values, this.#near.slice(-NEAR).toReversed());
    // Where the part begins is not known here, so small numbers could fit by chance.
    return part !== null && part.rows > 1 && (part.same > 1 || values.some(isLong)) ? part : null;
  }
  /** The best of all that fit. */
  #best(values: readonly (Decimal | null)[], starts: readonly Mark[]): Match | null {
    let best: Match | null = null;
    for (const from of starts) {
      const rows = this.#now.count - from.count;
      if (rows === 0) continue;
      let [same, zeros, off] = [0, 0, 0];
      values.forEach((n, k) => {
        if (n === null || this.#isNext(n, k)) return;
        const part = add(this.#now.sums[k] ?? ZERO, negate(from.sums[k] ?? ZERO));
        const size = add(this.#now.sizes[k] ?? ZERO, negate(from.sizes[k] ?? ZERO));
        if (!isClose(part, n, slackOf(size, rows))) off++;
        else if (n.c === 0n) zeros++;
        else same++;
      });
      if (same + zeros === 0 || (same === 0 && off > 0)) continue;
      if (best === null || off < best.off || (off === best.off && rows < best.rows))
        best = { rows, same, off };
      if (best.off === 0) break;
    }
    return best;
  }
}
/** So many digits do not come together by chance. */
const isLong = (n: Decimal | null): boolean =>
  n !== null && format(magnitude(n)).replaceAll(/\D/g, '').length > 3;
interface Match {
  rows: number;
  /** Numbers that fit and are no zero, and numbers that do not fit. */
  same: number;
  off: number;
}

/** The numbers prove a total, or they only fit. A chance is ruled out by how many of them there are. */
function verdictOf(
  c: Candidate,
  m: Match | null,
  values: readonly (Decimal | null)[],
): 'proven' | 'maybe' | 'no' {
  if (c.kind === 'formula') return m === null ? 'maybe' : 'proven';
  if (c.kind === 'sure') {
    if (m === null) return 'maybe';
    // One row above with the same number can be a chance, as with two shops that have one price.
    return m.rows > 1 || c.isOfPart || (m.off === 0 && m.same > 1) ? 'proven' : 'maybe';
  }
  if (m === null || m.same === 0 || m.rows < 2) return 'no';
  if (c.kind !== 'name' || m.off > 0) return c.kind === 'bare' && m.off > 0 ? 'no' : 'maybe';
  return m.same > 1 || values.some(isLong) ? 'proven' : 'maybe';
}

export interface TotalsOf {
  grid: Grid;
  range: Range;
  /** The rows of data by their place in the grid. */
  rows: readonly number[];
  names: readonly string[];
  column: (i: number) => Column;
}

/**
 * The rows that are totals, wherever they stand (L45, rule 6): by a word in any of their texts, by a formula over their
 * own column, or because the last one is the sum of those above. The numbers prove it or leave it open; a total may
 * stand below its rows or above them.
 */
export function totalsOf(t: TotalsOf): Totals {
  const { grid, rows } = t;
  const signs = signsIn(t);
  const numbers = t.names
    .map((_, i) => t.column(i))
    .filter((c) => c.info.type === 'number' || c.info.type === 'mixed');
  const last = rows.length - 1;
  // Most tables have no total. A quick look with numbers of the machine says so, and then it is all that is done.
  if (signs.size === 0 && !numbers.some((c) => isNear(t, c))) return NONE;
  if (!signs.has(last) && last > 0) signs.set(last, { kind: 'last', isOfPart: false });
  const valuesOf = (i: number): (Decimal | null)[] =>
    numbers.map((c) => {
      const cell = grid.findIn(rows[i] ?? 0, c.column);
      // A sum that the app stored before its cells changed is a total all the same.
      const worked = grid.differs.get(cell);
      const v = c.value(cell);
      return worked !== undefined ? parse(worked) : v.kind === 'number' ? parse(v.text) : null;
    });
  const verdicts = new Map<number, 'proven' | 'maybe'>();
  /** A row that is open and is called a total is none of the parts of another one. */
  const isPart = (i: number): boolean => {
    const c = signs.get(i);
    return c === undefined || (verdicts.get(i) !== 'proven' && c.kind !== 'sure' && c.kind !== 'formula');
  };
  const pass = (order: Iterable<number>, isUp: boolean): void => {
    const running = new Running(numbers.length);
    for (const i of order) {
      const c = signs.get(i);
      const values = valuesOf(i);
      if (c !== undefined && verdicts.get(i) !== 'proven' && !(isUp && c.kind === 'last')) {
        const match = running.match(values, c.kind === 'sure' || c.kind === 'formula');
        const verdict = verdictOf(c, match, values);
        if (verdict !== 'no') verdicts.set(i, verdict);
        // A total above its rows counts the last one among them, so that one is no total.
        if (isUp && verdict === 'proven' && match?.rows === running.count && signs.get(last)?.kind === 'last')
          verdicts.delete(last);
      }
      if (isPart(i)) running.add(values);
      else running.mark();
    }
  };
  pass(rows.keys(), false);
  const isOpen = [...signs].some(([i, c]) => c.kind !== 'last' && verdicts.get(i) !== 'proven');
  if (isOpen)
    pass(
      rows.map((_, i) => last - i),
      true,
    );
  const of = (verdict: 'proven' | 'maybe'): number[] =>
    [...verdicts].flatMap(([i, v]) => (v === verdict ? [rows[i] ?? 0] : [])).sort((a, b) => a - b);
  const named = [...signs]
    .filter(([i, c]) => c.kind === 'name' && !verdicts.has(i))
    .map(([i]) => rows[i] ?? 0);
  return { proven: of('proven'), maybe: of('maybe'), named };
}

/** What each row says of itself, by its place in the list of rows. */
function signsIn({ grid, rows, range, names }: TotalsOf): Map<number, Candidate> {
  const known = new Map<string, Sign | null>();
  const found = new Map<number, Candidate>();
  const parts: { i: number; column: number; of: string }[] = [];
  const bare: number[] = [];
  const body = { ...range, top: grid.rowNumber(rows[0] ?? 0) };
  rows.forEach((at, i) => {
    const [from, to] = grid.bounds(at);
    let hasText = false;
    let kind: Kind | null = null;
    for (let cell = from; cell < to; cell++) {
      const column = grid.columnOf(cell);
      if (column < range.left || column > range.right) continue;
      const formula = grid.formulas.get(cell);
      const own = { row: grid.rowNumber(at), column, name: names[column - range.left] ?? '', body };
      if (formula !== undefined && addsOwnColumn(formula, own)) kind = kind === 'sure' ? kind : 'formula';
      const text = grid.textOf(cell);
      if (text === null) continue;
      hasText ||= /\p{L}/u.test(text);
      let sign = known.get(text);
      if (sign === undefined) {
        sign = signOf(text);
        if (known.size < 10_000) known.set(text, sign);
      }
      if (sign === null) continue;
      if (sign.isSure) kind = 'sure';
      else {
        kind ??= 'name';
        if (sign.of !== '') parts.push({ i, column, of: sign.of });
      }
    }
    if (kind !== null) found.set(i, { kind, isOfPart: false });
    else if (!hasText) bare.push(i);
  });
  // Numbers without a word say something only where the other rows have words.
  if (bare.length * 5 <= rows.length) for (const i of bare) found.set(i, { kind: 'bare', isOfPart: false });
  ofParts({ grid, rows }, parts, found);
  return found;
}
/** `North Total` is a total by its name where another row of the same column says `North`. */
function ofParts(
  { grid, rows }: Pick<TotalsOf, 'grid' | 'rows'>,
  parts: readonly { i: number; column: number; of: string }[],
  found: Map<number, Candidate>,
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
      for (const i of sought.get(key) ?? []) {
        const kind = found.get(i)?.kind === 'formula' ? 'formula' : 'sure';
        found.set(i, { kind, isOfPart: true });
      }
      sought.delete(key);
    }
  });
}

/** Whether the last value of a column could be the sum of the others. */
function isNear({ grid, rows }: TotalsOf, c: Column): boolean {
  let [sum, size, last] = [0, 0, 0];
  rows.forEach((at, i) => {
    const v = c.value(grid.findIn(at, c.column));
    const n = v.kind === 'number' ? Number(v.text) : 0;
    if (i === rows.length - 1) last = n;
    else [sum, size] = [sum + n, size + Math.abs(n)];
  });
  return last !== 0 && Math.abs(sum - last) <= 1e-6 * size;
}
