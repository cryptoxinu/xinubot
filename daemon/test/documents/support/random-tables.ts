import { type Content, letter, makeBook } from '../../fixtures/workbooks/book.ts';
import type { MeasureFn, SheetQuery } from '../../../src/documents/types.ts';
import type { Condition } from '../../../src/documents/query/conditions.ts';

/**
 * Random tables from a small grammar, each with one question and its right answer. The answer comes from the records
 * that the table was made of and never from the file, so nothing here knows how a file is read.
 */

export interface Made {
  bytes: Buffer;
  name: string;
  query: SheetQuery;
  /** The right rows of the answer, a number as its digits. */
  truth: (string | null)[][];
  /** Nothing in the file or the question can be read in two ways. */
  isPlain: boolean;
  /** Two currencies or units are put together in one figure, so it is exact for nobody. */
  isMixed: boolean;
  /** What was put in, for whoever looks at a failure. */
  parts: string[];
}

/** The same draw for the same seed. */
export class Draw {
  #x: number;
  constructor(seed: number) {
    this.#x = Math.imul(seed + 1, 0x9e3779b1) >>> 0 || 1;
    for (let i = 0; i < 5; i++) this.below(2);
  }
  below(n: number): number {
    let x = this.#x;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#x = x >>> 0;
    return Math.floor((this.#x / 2 ** 32) * n);
  }
  between(a: number, b: number): number {
    return a + this.below(b - a + 1);
  }
  one<T>(list: readonly T[]): T {
    return list[this.below(list.length)] as T;
  }
  is(share: number): boolean {
    return this.below(1000) < share * 1000;
  }
  some<T>(list: readonly T[], n: number): T[] {
    const left = [...list];
    return Array.from(
      { length: Math.min(n, left.length) },
      () => left.splice(this.below(left.length), 1)[0] as T,
    );
  }
}

/** One record as it is meant, whatever the file makes of it. Amounts are in hundredths. */
interface RecordMade {
  group: string;
  item: string;
  amount: number;
  second: number;
  currency: string;
  unit: string;
  /** Months since January 2020. */
  month: number;
  day: number;
  kind: string;
  note: string;
}

const GROUPS = ['North', 'South', 'East', 'West', 'Centre', 'Coast'];
const ITEMS =
  'Lamp Desk Chair Sofa Shelf Clock Vase Rug Stool Bench Mirror Frame Plant Basket Candle Tray'.split(' ');
/** Names that a total may have. Most of them are in no list of words. */
const NAMES = (
  'Total|Grand Total|Subtotal|Sum|Overall|All|Totalt|Summa|Celkem|Toplam|Σ|Tot.|Endbetrag|Gesamt|Insgesamt|Everything|' +
  'Altogether|In all|Zusammen|Ensemble|Yhteensä|Összesen|Spolu|Skupaj|Ukupno|Cumul|Balance|Result|Figure|Position 99|x|-'
).split('|');
const MONTHS = 'January February March April May June July August September October November December'.split(
  ' ',
);

const digitsOf = (hundredths: number): string => {
  const text = String(Math.abs(hundredths)).padStart(3, '0');
  const all = `${text.slice(0, -2)}.${text.slice(-2)}`.replace(/\.?0+$/, '');
  return hundredths < 0 && all !== '0' ? `-${all}` : all;
};
/** Exact where it ends; both sides of the comparison are cut to the same length. */
export const cut = (digits: string): string => {
  if (!digits.includes('.')) return digits;
  return Number(digits)
    .toFixed(6)
    .replace(/\.?0+$/, '');
};

/** How large the numbers are. A total among numbers of one digit could be a chance, and then nobody knows. */
const SIZES = [
  { step: 1, least: 100, most: 99_999, times: 1 },
  { step: 1, least: 1_000, most: 5_000_000, times: 1 },
  { step: 100, least: 1, most: 9_999, times: 100 },
  { step: 100, least: 1_000, most: 900_000, times: 100 },
  { step: 5, least: 100, most: 60_000, times: 5 },
  // Small ones, among which a sum of others is found by chance.
  { step: 100, least: 1, most: 40, times: 100 },
  // Prices that come again and again.
  { step: 1000, least: 1, most: 9, times: 1990 },
];

type Row = { cells: Content[]; record?: RecordMade };
export type Trouble =
  | 'totals'
  | 'outline'
  | 'currencies'
  | 'units'
  | 'lookup currency'
  | 'merged down'
  | 'merged across'
  | 'once'
  | 'blank row'
  | 'below a named table'
  | 'units row'
  | 'names again'
  | 'headings'
  | 'averages'
  | 'group total'
  | 'old years'
  | 'short months'
  | 'kinds'
  | 'notes';
const TROUBLES: readonly Trouble[] = [
  ...([
    'totals',
    'totals',
    'totals',
    'outline',
    'outline',
    'currencies',
    'units',
    'lookup currency',
  ] as const),
  ...(['merged down', 'merged across', 'once', 'blank row', 'below a named table', 'units row'] as const),
  ...(['names again', 'headings', 'averages', 'group total', 'old years', 'short months'] as const),
];
/** Things that look like trouble and can be read in one way only. */
const HONEST: readonly Trouble[] = ['kinds', 'notes'];
/** Troubles of the rows, beside which those of the units can stand. */
const OF_ROWS: readonly Trouble[] = [
  'totals',
  'outline',
  'blank row',
  'once',
  'headings',
  'averages',
  'units row',
];
const KINDS = ['Total income', 'Wages', 'Fuel', 'Total assets'];

export function randomTable(seed: number, asked?: Trouble | 'none'): Made {
  const d = new Draw(seed);
  const trouble = asked ?? (d.is(0.5) ? d.one(TROUBLES) : d.is(0.2) ? d.one(HONEST) : 'none');
  const isHonest = trouble === 'none' || HONEST.includes(trouble);
  const beside =
    trouble !== 'none' && OF_ROWS.includes(trouble) && d.is(0.25)
      ? d.one(['currencies', 'units'] as const)
      : null;
  const isIn = (t: Trouble): boolean => trouble === t || beside === t;
  const parts: string[] = [trouble, ...(beside === null ? [] : [beside])];
  const isCsv =
    !(['merged down', 'merged across', 'below a named table', 'lookup currency'] as Trouble[]).some(isIn) &&
    d.is(0.4);

  // The records.
  const size = d.one(SIZES);
  const groups = d.some(GROUPS, d.between(2, 5));
  const pairs = isIn('currencies') || isIn('lookup currency');
  const currencies = pairs
    ? d.one([
        ['EUR', 'USD'],
        ['Euro', 'US Dollar'],
        ['EUR', 'BTC'],
        ['KES', 'UGX', 'TZS'],
        ['€', '£'],
      ])
    : [d.one(['EUR', 'USD', 'KES'])];
  const units = isIn('units')
    ? d.one([
        ['kg', 'g'],
        ['Box', 'Piece'],
        ['m', 'km', 'cm'],
      ])
    : [d.one(['kg', 'Box'])];
  const amount = (): number => size.times * d.between(size.least, size.most);
  const hasBack = d.is(0.15);
  const isOld = isIn('old years');
  const records: RecordMade[] = groups.flatMap((group) => {
    const items = d.some(ITEMS, d.between(isIn('once') || isIn('merged down') ? 2 : 1, 6));
    const own = d.one(currencies);
    return items.map((item) => ({
      ...{ group, item, unit: d.one(units), day: d.between(1, 28) },
      // Those of the old years were born from 1930 to 1968.
      month: isOld ? 12 * (d.between(1930, 1968) - 2020) + d.below(12) : d.between(0, 40),
      kind: '',
      note: d.is(0.4) ? d.one(['late', 'ok', 'gift']) : '',
      amount: (hasBack && d.is(0.1) ? -1 : 1) * amount(),
      second: 100 * d.between(2, 60),
      currency: isIn('lookup currency') ? own : d.one(currencies),
    }));
  });
  if (isIn('kinds'))
    records.splice(
      ...([0, records.length] as const),
      ...records.flatMap((r) =>
        KINDS.map((kind) => ({ ...r, kind, amount: amount(), second: 100 * d.between(2, 60) })),
      ),
    );
  if (isIn('group total') && records.length < 6) return randomTable(seed + 1_000_003, asked);
  const isSorted = !(isHonest && d.is(0.5));
  if (!isSorted) records.sort((a, b) => (a.item < b.item ? -1 : 1));

  // The columns.
  const hasCurrency = isIn('currencies') || (!isIn('lookup currency') && d.is(0.3));
  const hasUnit = isIn('units') || d.is(0.15);
  const hasMonth = d.is(0.5) || isIn('short months');
  const hasDay = !isIn('short months') && (d.is(0.3) || isOld);
  const hasSecond = d.is(0.4) || isIn('merged across');
  const monthForm = isIn('short months') ? 6 : d.below(6);
  const dayForm = isOld ? 3 : d.below(4);
  const inHeader = !hasCurrency && trouble !== 'lookup currency' && d.is(0.2) ? ' (EUR)' : '';
  const monthText = (m: number): string => {
    const [year, n] = [2020 + Math.floor(m / 12), ((m % 12) + 12) % 12];
    const name = MONTHS[n] ?? '';
    return (
      [
        `${name.slice(0, 3)} ${year}`,
        `${name} ${year}`,
        `${year}-${String(n + 1).padStart(2, '0')}`,
        `Q${Math.floor(n / 3) + 1} ${year}`,
        `${String(n + 1).padStart(2, '0')}/${year}`,
        `${year}-Q${Math.floor(n / 3) + 1}`,
        `${name.slice(0, 3)}-${String(year).slice(2)}`,
      ][monthForm] ?? ''
    );
  };
  const isoOf = (r: RecordMade): string =>
    `${2020 + Math.floor(r.month / 12)}-${String((((r.month % 12) + 12) % 12) + 1).padStart(2, '0')}-${String(r.day).padStart(2, '0')}`;
  const dayText = (r: RecordMade): string => {
    const [y = '', , day = ''] = isoOf(r).split('-');
    const name = MONTHS[((r.month % 12) + 12) % 12]?.slice(0, 3) ?? '';
    return [
      isoOf(r),
      `${Number(day)}-${name}-${y}`,
      `${day} ${name} ${y}`,
      `${Number(day)}-${name}-${y.slice(2)}`,
    ][dayForm] as string;
  };
  const amountName = `${d.one(['Amount', 'Value', 'Betrag'])}${inHeader}`;
  type ColumnMade = { name: string; of: (r: RecordMade) => Content; isSum?: (r: RecordMade) => number };
  const columns: ColumnMade[] = [
    { name: 'Region', of: (r) => r.group },
    { name: 'Item', of: (r) => r.item },
    ...(isIn('kinds') ? [{ name: 'Variable', of: (r: RecordMade) => r.kind }] : []),
    ...(isIn('notes') ? [{ name: 'Note', of: (r: RecordMade) => r.note || null }] : []),
    ...(hasMonth ? [{ name: 'Period', of: (r: RecordMade) => monthText(r.month) }] : []),
    ...(hasDay ? [{ name: 'Day', of: (r: RecordMade) => dayText(r) }] : []),
    { name: amountName, of: (r) => r.amount / 100, isSum: (r) => r.amount },
    ...(hasSecond
      ? [{ name: 'Pieces', of: (r: RecordMade) => r.second / 100, isSum: (r: RecordMade) => r.second }]
      : []),
    ...(hasCurrency
      ? [{ name: d.one(['Currency', 'Währung', 'Curr.']), of: (r: RecordMade) => r.currency }]
      : []),
    ...(hasUnit ? [{ name: d.one(['Unit', 'Einheit']), of: (r: RecordMade) => r.unit }] : []),
  ];
  const [width, amountAt] = [columns.length, columns.findIndex((c) => c.name === amountName)];
  const rowOf = (r: RecordMade): Row => ({ cells: columns.map((c) => c.of(r)), record: r });
  const summary = (label: string, of: readonly RecordMade[], at = 0): Row => ({
    cells: columns.map((c, i) =>
      i === at && label !== ''
        ? label
        : c.isSum === undefined
          ? null
          : of.reduce((n, r) => n + (c.isSum?.(r) ?? 0), 0) / 100,
    ),
  });

  // The rows with what stands among them.
  let rows: Row[] = [];
  const byGroup = groups.map((g) => records.filter((r) => r.group === g));
  const totalName = (): string => d.one([...NAMES, '']);
  const merges: string[] = [];
  /** The rows of the whole world, one for each item. */
  const worlds: RecordMade[] = [];
  /** Rows of the sheet above the first record. */
  const above = 1;
  switch (trouble) {
    case 'totals': {
      const [place, name] = [d.one(['below', 'above', 'groups below', 'groups above'] as const), totalName()];
      const at = d.is(0.3) ? 1 : 0;
      parts.push(place, `"${name}"`);
      if (place === 'below' || place === 'above') {
        rows = records.map(rowOf);
        const all = summary(name, records, at);
        rows = place === 'below' ? [...rows, all] : [all, ...rows];
      } else {
        const isNamed = d.is(0.3);
        for (const own of byGroup) {
          const total = summary(isNamed ? `${own[0]?.group} ${name}`.trim() : name, own, at);
          rows.push(...(place === 'groups below' ? [...own.map(rowOf), total] : [total, ...own.map(rowOf)]));
        }
        if (d.is(0.5)) rows.push(summary(d.one(['Total', 'Grand Total', ...NAMES]), records, at));
      }
      break;
    }
    case 'outline':
      for (const own of byGroup) {
        rows.push(summary(own[0]?.group ?? '', own));
        rows.push(
          ...own.map((r) => ({ cells: rowOf(r).cells.map((c, i) => (i === 0 ? null : c)), record: r })),
        );
      }
      if (d.is(0.7)) rows.push(summary(d.one(['Grand Total', 'Gesamtergebnis', 'All']), records));
      break;
    case 'group total':
      rows = records.map(rowOf);
      for (const item of [...new Set(records.map((r) => r.item))]) {
        const own = records.filter((r) => r.item === item);
        const all = summary('World', own);
        all.cells[1] = item;
        rows.push(all);
        const [first] = own;
        if (first !== undefined)
          worlds.push({
            ...{ ...first, amount: own.reduce((n, r) => n + r.amount, 0) },
            second: own.reduce((n, r) => n + r.second, 0),
          });
      }
      break;
    case 'averages': {
      rows = records.map(rowOf);
      const n = records.length;
      const mean = (of: (r: RecordMade) => number): number =>
        Math.round(records.reduce((s, r) => s + of(r), 0) / n) / 100;
      rows.push(
        {
          cells: columns.map((c, i) => (i === 0 ? 'Average' : c.isSum === undefined ? null : mean(c.isSum))),
        },
        { cells: columns.map((c, i) => (i === 0 ? 'Count' : c.isSum === undefined ? null : n)) },
      );
      break;
    }
    case 'headings':
      for (const own of byGroup) rows.push({ cells: [`${own[0]?.group} region`] }, ...own.map(rowOf));
      break;
    case 'units row':
      rows = [
        { cells: columns.map((c) => (c.name === amountName ? 'EUR' : c.name === 'Pieces' ? 'pcs' : '-')) },
        ...records.map(rowOf),
      ];
      break;
    case 'names again': {
      rows = records.map(rowOf);
      rows.splice(d.between(1, rows.length), 0, { cells: columns.map((c) => c.name) });
      break;
    }
    case 'once':
      rows = byGroup.flatMap((own) =>
        own.map((r, i) => ({
          cells: rowOf(r).cells.map((c, k) => (k === 0 && i > 0 ? null : c)),
          record: r,
        })),
      );
      break;
    case 'merged down':
      for (const own of byGroup) {
        const top = rows.length + above + 1;
        if (own.length > 1) merges.push(`A${top}:A${top + own.length - 1}`);
        rows.push(
          ...own.map((r, i) => ({
            cells: rowOf(r).cells.map((c, k) => (k === 0 && i > 0 ? null : c)),
            record: r,
          })),
        );
      }
      break;
    case 'merged across': {
      rows = records.map(rowOf);
      const at = d.below(rows.length);
      (rows[at] as Row).cells[amountAt + 1] = null;
      merges.push(`${letter(amountAt + 1)}${at + 2}:${letter(amountAt + 2)}${at + 2}`);
      break;
    }
    case 'blank row': {
      rows = records.map(rowOf);
      const at = d.between(1, rows.length - 1);
      rows.splice(at, 0, { cells: [] });
      break;
    }
    case 'none':
    case 'units':
    case 'currencies':
    case 'lookup currency':
    case 'below a named table':
    case 'old years':
    case 'short months':
    case 'kinds':
    case 'notes':
      rows = records.map(rowOf);
  }
  const hasFooter = trouble !== 'below a named table' && d.is(0.2);
  if (hasFooter) {
    const text = d.one([
      'Source: Office of Statistics',
      '* provisional',
      'Quelle: eigene Erhebung',
      'Printed on 3 March 2026',
      'Note: figures are rounded to whole numbers and may change later',
    ]);
    parts.push(`footer "${text}"`);
    if (d.is(0.4) && !isCsv) rows.push({ cells: [] });
    rows.push({ cells: [text] });
  }

  // The question.
  type Question = { query: Omit<SheetQuery, 'table'>; truth: (string | null)[][] };
  let isMixed = false;
  const plain = question();
  function question(): Question {
    const isAcross = isIn('merged across');
    const second = hasSecond && (isAcross || d.is(0.2));
    const own = (r: RecordMade): number => (second ? r.second : r.amount);
    const column = second ? 'Pieces' : amountName;
    const fn: MeasureFn = d.one(['sum', 'sum', 'sum', 'avg', 'max', 'count'] as const);
    const figure = (all: readonly RecordMade[]): string | null => {
      const kinds = new Set(all.map((r) => (inHeader === '' ? `${r.currency} ${r.unit}` : r.currency)));
      if (fn !== 'count' && !second && kinds.size > 1) isMixed = true;
      if (fn === 'count') return String(all.length);
      if (all.length === 0) return null;
      const sum = all.reduce((n, r) => n + own(r), 0);
      return fn === 'sum'
        ? digitsOf(sum)
        : fn === 'avg'
          ? cut(String(sum / all.length / 100))
          : digitsOf(Math.max(...all.map(own)));
    };
    const measures = [{ fn, ...(fn === 'count' ? {} : { column }), as: 'f' }];
    if (isIn('kinds')) {
      const kind = d.one(KINDS);
      parts.push('kinds', fn);
      return d.is(0.5)
        ? {
            query: { groupBy: ['Variable'], measures },
            truth: KINDS.map((k) => [k, figure(records.filter((r) => r.kind === k))]),
          }
        : {
            query: { where: [{ field: 'Variable', op: 'eq', value: kind }], measures },
            truth: [[figure(records.filter((r) => r.kind === kind))]],
          };
    }
    if (isIn('notes') && d.is(0.7)) {
      const said = records.find((r) => r.note !== '')?.note;
      if (said !== undefined) {
        parts.push('where note', fn);
        return {
          query: { where: [{ field: 'Note', op: 'eq', value: said }], measures },
          truth: [[figure(records.filter((r) => r.note === said))]],
        };
      }
    }
    if (isOld) {
      parts.push('born', fn);
      return {
        query: { where: [{ field: 'Day', op: 'lt', value: '1950-01-01' }], measures },
        truth: [[figure(records.filter((r) => isoOf(r) < '1950'))]],
      };
    }
    const isOnGroup = ['once', 'merged down', 'outline'].includes(trouble) && d.is(0.7);
    const kind = isOnGroup
      ? d.one(['group', 'where group'] as const)
      : d.one([
          'all',
          'all',
          'group',
          'where group',
          'where period',
          'latest',
          'where item',
          'absent',
        ] as const);
    parts.push(kind, fn);
    const where = (c: Condition, is: (r: RecordMade) => boolean) => ({
      query: { where: [c], measures },
      truth: [[figure(records.filter(is))]],
    });
    switch (kind) {
      case 'all':
        return { query: { measures }, truth: [[figure(records)]] };
      case 'group':
        return {
          query: { groupBy: ['Region'], measures },
          truth: [
            ...groups.map((g) => [g, figure(records.filter((r) => r.group === g))]),
            // Whoever asks for each region gets that of the whole world as the file has it.
            ...(isIn('group total') ? [['World', figure(worlds)]] : []),
          ],
        };
      case 'where group': {
        const g = d.one(groups);
        return where({ field: 'Region', op: 'eq', value: g }, (r) => r.group === g);
      }
      case 'where item': {
        const { item } = d.one(records);
        return where({ field: 'Item', op: 'eq', value: item }, (r) => r.item === item);
      }
      case 'absent':
        return where({ field: amountName, op: 'gt', value: 90_000_000 }, () => false);
      case 'where period': {
        if (!hasMonth) return { query: { measures }, truth: [[figure(records)]] };
        const isQuarter = monthForm === 3 || monthForm === 5;
        const { month } = d.one(records);
        const [year, n] = [2020 + Math.floor(month / 12), month % 12];
        const value = isQuarter
          ? `${year}-Q${Math.floor(n / 3) + 1}`
          : `${year}-${String(n + 1).padStart(2, '0')}`;
        const span = isQuarter ? 3 : 1;
        return where(
          { field: 'Period', op: 'eq', value },
          (r) => Math.floor(r.month / span) === Math.floor(month / span),
        );
      }
      case 'latest': {
        const field = hasDay ? 'Day' : hasMonth ? 'Period' : null;
        if (field === null) return { query: { measures }, truth: [[figure(records)]] };
        const span = hasDay ? 0 : monthForm === 3 || monthForm === 5 ? 3 : 1;
        const key = (r: RecordMade): number =>
          span === 0 ? r.month * 40 + r.day : Math.floor(r.month / span);
        const last = Math.max(...records.map(key));
        const [found] = records.filter((r) => key(r) === last);
        const told = found === undefined ? null : hasDay ? isoOf(found) : monthText(found.month);
        return { query: { columns: [field], sort: [{ field, dir: 'desc' }], limit: 1 }, truth: [[told]] };
      }
    }
  }

  // The file.
  const names = columns.map((c) => c.name);
  const cellsOf = rows.map((r) => r.cells);
  if (isCsv) {
    const mark = d.one([';', ',', '\t']);
    const isComma = mark !== ',' && d.is(0.5);
    const field = (c: Content): string => {
      if (typeof c !== 'number') return typeof c === 'object' ? '' : String(c);
      const text = c.toFixed(2);
      return isComma ? text.replace('.', ',') : text;
    };
    const lines = [names, ...cellsOf].map((r) =>
      Array.from({ length: width }, (_, i) => field(r[i] ?? null))
        .map((t) => (t.includes(mark) ? `"${t}"` : t))
        .join(mark),
    );
    const ended = lines.map((l) => (l.replaceAll(mark, '') === '' ? '' : l));
    const last =
      hasFooter && d.is(0.5)
        ? ended.map((l, i) => (i === ended.length - 1 ? (cellsOf.at(-1)?.[0] as string) : l))
        : ended;
    const height = trouble === 'blank row' ? cellsOf.findIndex((c) => c.length === 0) + 1 : rows.length + 1;
    return {
      ...{ bytes: Buffer.from(`${last.join('\n')}\n`), name: 'a.csv', truth: plain.truth, parts },
      query: { table: `Sheet1!A1:${letter(width)}${height}`, ...plain.query },
      ...{ isPlain: isHonest, isMixed },
    };
  }
  const isNamed = trouble === 'below a named table';
  const inside = isNamed ? d.between(1, records.length - 1) : 0;
  const blank = cellsOf.findIndex((c) => c.length === 0);
  const height = isNamed ? inside + 1 : (blank < 0 ? rows.length : blank) + 1;
  const lookup =
    trouble === 'lookup currency'
      ? {
          lookup: {
            table: `Places!A1:B${groups.length + 1}`,
            on: ['Region', 'Region'] as [string, string],
            take: ['Currency'],
          },
        }
      : {};
  const bytes = makeBook({
    sheets: [
      {
        name: 'Data',
        rows: [names, ...cellsOf],
        ...(merges.length === 0 ? {} : { merges }),
        ...(isNamed ? { tables: [{ name: 'T', ref: `A1:${letter(width)}${height}` }] } : {}),
      },
      ...(trouble === 'lookup currency'
        ? [
            {
              name: 'Places',
              rows: [
                ['Region', 'Currency'],
                ...groups.map((g) => [g, records.find((r) => r.group === g)?.currency ?? '']),
              ],
            },
          ]
        : []),
    ],
  });
  return {
    ...{ bytes, name: 'a.xlsx', truth: plain.truth, parts, isPlain: isHonest, isMixed },
    query: { table: isNamed ? 'T' : `Data!A1:${letter(width)}${height}`, ...plain.query, ...lookup },
  };
}
