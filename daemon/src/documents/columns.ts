import { type DateText, dateText } from './dates.ts';
import { currencyOf } from './formats.ts';
import type { Grid, Value } from './grid.ts';
import { type NumberText, numberText } from './numbers.ts';
import { letterOf } from './refs.ts';
import type { ColumnInfo, ColumnNote, ColumnType, DateOrder, Reading } from './types.ts';

/** From this share of its cells a column has a type (L45, rule 7). */
const MOST = 0.95;
/** From this share on its texts are read. Below 95 percent the column is `mixed`, and what is no number is listed. */
const HALF = 0.5;
const ORDERS: readonly DateOrder[] = ['dmy', 'mdy', 'ymd'];

/** How the texts of a column are read, once for all of them. */
export type TextRule = { decimal: '.' | ',' } | { order: DateOrder } | 'bool' | null;

export interface Column {
  info: ColumnInfo;
  column: number;
  /** Cells of which a text was read as a number. */
  fromText: number;
  /** Cells that hold something of another kind than the most. */
  others: number;
  /** What its numbers count, the most frequent first. `''`, among others: cells that do not say it. */
  units: string[];
  /** How its texts are read, null when they are texts. */
  rule: TextRule;
  /** Days with a year of two digits that lie in the future as they were read, so the century may be the one before. */
  guessed: { count: number; years: string } | null;
  /** What one of its values counts, `''` when nobody says. */
  unitOf(v: Value): string;
  /** The value of a cell, a text by the rule of its column. */
  value(cell: number): Value;
}

/** The first and the last year of some days. */
class Years {
  first = '';
  last = '';
  add(day: string): void {
    const year = day.slice(0, 4);
    if (this.first === '' || year < this.first) this.first = year;
    if (year > this.last) this.last = year;
  }
  addAll(other: Years): void {
    if (other.first === '') return;
    this.add(other.first);
    this.add(other.last);
  }
}

const spanOf = ({ first, last }: Years): string => (first === last ? first : `${first}-${last}`);

/** What one text could be. */
interface Said {
  number: NumberText | null;
  day: DateText | null;
  isMonth: boolean;
  isTruth: boolean;
}
function saidBy(text: string): Said {
  const number = numberText(text);
  return {
    number,
    day: number === null || number.point !== number.comma ? dateText(text) : null,
    isMonth: /^(?:0[1-9]|1[0-2])\.(?:19|20)\d{2}$/.test(text),
    isTruth: /^(?:true|false|wahr|falsch)$/i.test(text),
  };
}
/** So many different texts of a column are read once only. */
const MOST_KNOWN = 10_000;

/** What the texts of a column could be, with a count for each. */
class Texts {
  all = 0;
  numbers = 0;
  days = 0;
  truths = 0;
  zeros = 0;
  long = 0;
  /** How many are a number when the point, or the comma, is the decimal mark, and how many say only that. */
  readonly read = { '.': 0, ',': 0 };
  readonly #only = { '.': 0, ',': 0 };
  #either = 0;
  percents = 0;
  readonly units = new Map<string, number>();
  readonly orders: Record<DateOrder, number> = { dmy: 0, mdy: 0, ymd: 0 };
  #sameDay = 0;
  #points = 0;
  withTime = 0;
  readonly years: Record<DateOrder, Years> = { dmy: new Years(), mdy: new Years(), ymd: new Years() };
  /** Of the years with two digits those that are still to come. */
  readonly coming: Record<DateOrder, { count: number; years: Years }> = {
    dmy: { count: 0, years: new Years() },
    mdy: { count: 0, years: new Years() },
    ymd: { count: 0, years: new Years() },
  };
  readonly #today: string;
  /** `03.2024`: a month, though it reads as a number. */
  months = 0;
  readonly zones = new Set<string>();
  /** After this many that are neither, no text is looked at closely again: it cannot reach the share. */
  readonly #most: number;
  #neither = 0;
  readonly #known = new Map<string, Said>();

  constructor(rows: number, today: string) {
    this.#today = today;
    this.#most = Math.max(20, rows * HALF);
  }

  add(text: string): void {
    this.all++;
    if (this.#neither > this.#most) return;
    let said = this.#known.get(text);
    if (said === undefined) {
      said = saidBy(text);
      if (this.#known.size < MOST_KNOWN) this.#known.set(text, said);
    }
    const { number, day } = said;
    if (said.isMonth) this.months++;
    if (number !== null) this.#number(number);
    if (day !== null) this.#day(day);
    if (said.isTruth) this.truths++;
    else if (number === null && day === null) this.#neither++;
  }
  #number(n: NumberText): void {
    this.numbers++;
    if (n.zeros === true) this.zeros++;
    if (n.long === true) this.long++;
    if (n.point !== null) this.read['.']++;
    if (n.comma !== null) this.read[',']++;
    if (n.comma === null) this.#only['.']++;
    else if (n.point === null) this.#only[',']++;
    else if (n.point !== n.comma) this.#either++;
    if (n.percent === true) this.percents++;
    const unit = n.percent === true ? '%' : (n.unit ?? '');
    this.units.set(unit, (this.units.get(unit) ?? 0) + 1);
  }
  #day(d: DateText): void {
    this.days++;
    if (d.hasPoints === true) this.#points++;
    this.zones.add(d.zone);
    if (d.time !== '') this.withTime++;
    for (const o of ORDERS) {
      const day = d.days[o];
      if (day === undefined) continue;
      this.orders[o]++;
      this.years[o].add(day);
      if (d.isShort === true && day > this.#today) {
        this.coming[o].count++;
        this.coming[o].years.add(day);
      }
    }
    if (d.days.dmy === d.days.ymd && d.days.mdy === d.days.ymd) this.#sameDay++;
  }

  /** Null when the values do not settle it, or settle it both ways. */
  get mark(): '.' | ',' | null {
    const [point, comma] = [this.#only['.'], this.#only[',']];
    if (point > 0 && comma > 0) return null;
    if (point > 0) return '.';
    return comma > 0 ? ',' : this.#either > 0 ? null : '.';
  }
  /**
   * The one order in which every date is a day. `hasCommas`: the amounts beside them have a comma before the fraction, and
   * whoever writes those and puts points into a day (`31.01.24`, `05.02.2024`) begins it with the day.
   */
  order(hasCommas: () => boolean): DateOrder | null {
    if (this.zones.size > 1) return null;
    if (this.#sameDay === this.days) return 'ymd';
    const whole = ORDERS.filter((o) => this.orders[o] === this.days);
    if (whole.length === 1) return whole[0] ?? null;
    return whole.includes('dmy') && this.#points === this.days && hasCommas() ? 'dmy' : null;
  }
}

/** Applies the rule to one text. A text that the rule cannot read stays one. */
function byRule(v: Value, rule: TextRule): Value {
  if (v.kind !== 'text' || rule === null) return v;
  if (rule === 'bool') {
    const isTrue = /^(?:true|wahr)$/i.test(v.text);
    return isTrue || /^(?:false|falsch)$/i.test(v.text) ? { ...v, kind: 'bool', text: String(isTrue) } : v;
  }
  if ('decimal' in rule) {
    const n = numberText(v.text);
    const digits = rule.decimal === '.' ? n?.point : n?.comma;
    if (n == null || digits == null) return v;
    return {
      ...{ kind: 'number', text: digits, status: v.status },
      ...(n.unit === undefined ? {} : { unit: n.unit }),
      ...(n.percent === true ? { percent: true } : {}),
    };
  }
  const d = dateText(v.text);
  const day = d?.days[rule.order];
  if (d == null || day === undefined) return v;
  return {
    ...{ kind: d.time === '' ? 'date' : 'datetime', text: d.time === '' ? day : `${day}T${d.time}` },
    ...(d.zone === '' ? {} : { unit: d.zone }),
    status: v.status,
  };
}

/** `Amount (EUR)` and `Preis in €` say what the column counts. */
export function unitIn(header: string): string | null {
  const m = /[([]([^()[\]]{1,12})[)\]]\s*$|\bin (\S{1,4})\s*$/i.exec(header);
  return m === null ? null : currencyOf(m[1] ?? m[2] ?? '');
}

type Tally = Record<'number' | 'percent' | 'text' | 'bool' | 'date' | 'datetime', number>;

/** The type with its share, by the kinds of all cells that have a value. */
function typeOf(t: Tally, all: number): { type: ColumnType; share: number; others: number } {
  if (all === 0) return { type: 'empty', share: 1, others: 0 };
  const numbers = t.number + t.percent;
  const moments = t.date + t.datetime;
  const shares: [ColumnType, number][] = [
    [t.percent >= MOST * numbers ? 'percent' : 'number', numbers],
    [t.date >= MOST * moments ? 'date' : 'datetime', moments],
    ['text', t.text],
    ['bool', t.bool],
  ];
  const [type, count] = shares.reduce((a, b) => (b[1] > a[1] ? b : a));
  const share = count / all;
  return {
    type: share >= MOST ? type : 'mixed',
    share: Math.round(share * 1000) / 1000,
    others: all - count,
  };
}

/**
 * What a column is, from all of its cells. `cells`: calls for every cell of the column in the rows of data.
 * `isText`: a CSV, in which every value is a text by nature and nobody has to be told so.
 */
export function inspect(o: {
  grid: Grid;
  column: number;
  name: string;
  rows: number;
  cells: (call: (cell: number) => void) => void;
  isText: boolean;
  today: string;
  /** Whether amounts beside it are written with a comma before the fraction. Asked only where the days leave it open. */
  hasCommas?: () => boolean;
  stated?: Reading | undefined;
}): Column {
  const { grid, column, name, stated } = o;
  const texts = new Texts(o.rows, o.today);
  const typed: Tally = { number: 0, percent: 0, text: 0, bool: 0, date: 0, datetime: 0 };
  const units = new Map<string, number>();
  const years = new Years();
  let [formulas, all, long] = [0, 0, 0];
  o.cells((cell) => {
    const v = grid.value(cell);
    if (grid.formulas.has(cell)) formulas++;
    if (v.kind === 'empty' || v.kind === 'bad') return;
    all++;
    if (v.kind === 'text') {
      typed.text++;
      texts.add(v.text);
      if (v.text.length > 15 && /^\d{16,}$/.test(v.text)) long++;
      return;
    }
    typed[v.percent === true ? 'percent' : v.kind]++;
    if (v.kind === 'date' || v.kind === 'datetime') years.add(v.text);
    if (v.kind !== 'number') return;
    const unit = v.percent === true ? '%' : (v.unit ?? '');
    units.set(unit, (units.get(unit) ?? 0) + 1);
  });

  const { rule, note } = ruleOf(texts, typed, all, long, { stated, hasCommas: o.hasCommas ?? (() => false) });
  const value = (cell: number): Value => {
    const v = grid.value(cell);
    return rule === null ? v : byRule(v, rule);
  };
  const { tally, fromText } = read(texts, typed, rule);
  if (fromText > 0) for (const [u, n] of texts.units) units.set(u, (units.get(u) ?? 0) + n);
  if (rule !== null && rule !== 'bool' && 'order' in rule) years.addAll(texts.years[rule.order]);
  if (rule !== null && rule !== 'bool' && 'order' in rule)
    for (const zone of texts.zones) if (zone !== '') units.set(zone, texts.days);
  const coming = rule !== null && rule !== 'bool' && 'order' in rule ? texts.coming[rule.order] : null;
  const told = o.isText ? 0 : fromText;
  const { type, share, others } = typeOf(tally, all);
  const inHeader = unitIn(name);
  const named = [...units].sort((a, b) => b[1] - a[1]).map(([u]) => u);
  // A cell without a sign counts what the others or the header say. Only percent beside plain numbers is two things.
  const isShare = named.includes('%') && named.length > 1;
  const own = isShare ? named : named.filter((u) => u !== '');
  const counted = inHeader !== null && units.size > 0 && !own.includes(inHeader) ? [...own, inHeader] : own;
  const last: ColumnNote | undefined =
    note ?? (counted.length > 1 ? 'mixed_units' : told > 0 ? 'numbers_as_text' : undefined);
  const [unit] = counted;
  return {
    ...{ column, fromText: told, others, units: counted, rule, value },
    guessed:
      coming === null || coming.count === 0 ? null : { count: coming.count, years: spanOf(coming.years) },
    unitOf: (v) =>
      v.percent === true ? '%' : (v.unit ?? inHeader ?? (counted.length === 1 ? (unit ?? '') : '')),
    info: {
      ...{ name, letter: letterOf(column), share, formula: formulas > 0, type },
      ...(counted.length === 1 && unit !== undefined && unit !== '%' ? { unit } : {}),
      ...(last === undefined ? {} : { note: last }),
      ...(years.first === '' ? {} : { years: spanOf(years) }),
    },
  };
}

/** The kinds of all cells once the texts are read by the rule. `fromText`: those that became numbers. */
function read(texts: Texts, typed: Tally, rule: TextRule): { tally: Tally; fromText: number } {
  if (rule === null) return { tally: typed, fromText: 0 };
  if (rule === 'bool') return { tally: { ...typed, text: 0, bool: typed.bool + typed.text }, fromText: 0 };
  if ('order' in rule) {
    const n = texts.orders[rule.order];
    const [datetime, date] = [typed.datetime + texts.withTime, typed.date + Math.max(0, n - texts.withTime)];
    return { tally: { ...typed, text: typed.text - n, date, datetime }, fromText: 0 };
  }
  const n = texts.read[rule.decimal];
  const percents = Math.min(n, texts.percents);
  return {
    tally: {
      ...typed,
      text: typed.text - n,
      percent: typed.percent + percents,
      number: typed.number + n - percents,
    },
    fromText: n,
  };
}

function ruleOf(
  texts: Texts,
  typed: Tally,
  all: number,
  long: number,
  { stated, hasCommas }: { stated: Reading | undefined; hasCommas: () => boolean },
): { rule: TextRule; note?: ColumnNote } {
  if (stated?.dates !== undefined) return { rule: { order: stated.dates } };
  if (stated?.decimal !== undefined) return { rule: { decimal: stated.decimal } };
  if (texts.all === 0) return { rule: null };
  const reaches = (n: number): boolean => n > 0 && n >= HALF * all;
  // Dates first: a day such as 05.04.2026 is no number, and a number is no day in two parts.
  if (reaches(texts.days + typed.date + typed.datetime) && texts.days > 0) {
    const order = texts.order(hasCommas);
    return order === null ? { rule: null, note: 'ambiguous_date' } : { rule: { order } };
  }
  // Each a month with its year, so no amounts, and their order is not that of numbers.
  if (texts.months === all) return { rule: null };
  if (reaches(texts.numbers + typed.number + typed.percent) && texts.numbers > 0) {
    if (texts.zeros > 0) return { rule: null, note: 'leading_zeros' };
    if (texts.long > 0 || long > 0) return { rule: null, note: 'long_digits' };
    const { mark } = texts;
    return mark === null ? { rule: null, note: 'ambiguous_decimal' } : { rule: { decimal: mark } };
  }
  if (long > 0) return { rule: null, note: 'long_digits' };
  return { rule: texts.truths === all ? 'bool' : null };
}
