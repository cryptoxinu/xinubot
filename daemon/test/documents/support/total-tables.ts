import { type Content, letter, makeBook } from '../../fixtures/workbooks/book.ts';
import type { MeasureFn, SheetQuery } from '../../../src/documents/types.ts';
import { Draw } from './random-tables.ts';

/** A small table with one question. The truth comes from the records alone, and no total is one of them. */
export interface Summed {
  bytes: Buffer;
  name: string;
  query: SheetQuery;
  truth: (string | null)[][];
  /** Some row of the file is the sum of others. */
  hasTotals: boolean;
  parts: string[];
}

/** How numbers look: counts of heads, budgets in round steps, and statistics of which each figure was rounded alone. */
const LOOKS = [
  { name: 'heads', least: 1, most: 60, step: 1 },
  { name: 'tens', least: 1, most: 40, step: 10 },
  { name: 'hundreds', least: 1, most: 90, step: 100 },
  { name: 'thousands', least: 1, most: 60, step: 1000 },
  { name: 'quarter millions', least: 1, most: 24, step: 250_000 },
  { name: 'four digits', least: 1000, most: 9999, step: 1 },
  { name: 'six digits', least: 1000, most: 999_999, step: 1 },
  { name: 'rounded, four digits', least: 1000, most: 9999, step: 1, isRounded: true },
  { name: 'rounded, six digits', least: 10_000, most: 999_999, step: 1, isRounded: true },
  { name: 'rounded, to thousands', least: 10_000, most: 900_000, step: 1000, isRounded: true },
];
const NAMES = (
  'World|Overall|All|All regions|All industries|Company|Alle|||Zorvex|Everything|Block A|Office|Combined|Ganze Firma|' +
  '4711|Persons|x'
).split('|');
const REGIONS = 'North South East West Centre Coast'.split(' ');
const ITEMS =
  'Lamp Desk Chair Sofa Shelf Clock Vase Rug Stool Bench Mirror Frame Plant Basket Candle Tray'.split(' ');
const SHAPES = [
  ...(['all in the middle', 'all in the middle', 'all at an edge', 'groups below', 'groups above'] as const),
  ...(['groups and all', 'all above groups', 'one group', 'each year', 'each item', 'each level'] as const),
] as const;
export type Shape = (typeof SHAPES)[number] | 'none';

interface Unit {
  year: number;
  region: string;
  item: string;
  value: number;
  second: number;
}
const sum = (all: readonly Unit[], of: (r: Unit) => number): number => all.reduce((n, r) => n + of(r), 0);

export function summedTable(seed: number, asked?: Shape): Summed {
  const d = new Draw(seed);
  const shape: Shape = asked ?? d.one(SHAPES);
  const look = d.one(LOOKS);
  const { isRounded = false } = look;
  const amount = (): number =>
    isRounded
      ? d.between(look.least * 10, look.most * 10) / 10 + d.below(10) / 100
      : look.step * d.between(look.least, look.most);
  const said = (v: number): number => (isRounded ? Math.round(v / look.step) * look.step : v);
  const isLevels = shape === 'each level';
  const isYears = isLevels || shape === 'each year' || (shape === 'none' && d.is(0.25));
  const years = isYears ? d.some([2019, 2020, 2021, 2022], d.between(2, 4)).sort() : [2024];
  // Some tables have one name for each row, and some a group beside it.
  const isList = shape.startsWith('all ') && shape !== 'all above groups' ? d.is(0.5) : false;
  const isFlat = isList || (shape === 'none' && d.is(0.3));
  const places = (isLevels ? ['Level 1'] : d.some(REGIONS, d.between(2, 4))).map((region) => ({
    region,
    items: d.some(ITEMS, d.between(2, 5)),
  }));
  if (shape === 'each item') {
    const [first] = places;
    for (const p of places) p.items = first?.items ?? [];
    if (places.length < 3) places.push({ region: 'Isle', items: first?.items ?? [] });
  }
  const records: Unit[] = years.flatMap((year) =>
    places.flatMap(({ region, items }) =>
      items.map((item) => ({ year, region, item, value: amount(), second: d.between(1, 90) })),
    ),
  );
  if (isFlat) {
    // One name for each row, none of them twice.
    const own = d.some(ITEMS, Math.min(records.length, d.between(3, 12)));
    records.splice(own.length);
    records.forEach((r, i) => (r.item = own[i] ?? ''));
  }
  const name = d.one(NAMES);
  const hasSecond = d.is(0.3);
  type Line = { year: number; region: string | null; item: string | null; of: readonly Unit[] };
  const line = (r: Unit): Line => ({ year: r.year, region: r.region, item: r.item, of: [r] });
  const label = (of: readonly Unit[], region: string | null, item: string | null): Line => ({
    ...{ year: of[0]?.year ?? 0, region: region === '' ? null : region, item: item === '' ? null : item, of },
  });
  // The name of a total stands in one column or in the other, and the group beside it or not.
  const isInFirst = d.is(0.5);
  const all = (of: readonly Unit[]): Line =>
    isFlat ? label(of, null, name) : isInFirst ? label(of, name, null) : label(of, null, name);
  const group = (of: readonly Unit[]): Line =>
    isInFirst ? label(of, name, null) : label(of, of[0]?.region ?? '', name);
  const byRegion = places
    .map((p) => records.filter((r) => r.region === p.region))
    .filter((g) => g.length > 0);
  let lines: Line[] = records.map(line);
  switch (shape) {
    case 'none':
      if (d.is(0.4)) lines.sort((a, b) => ((a.item ?? '') < (b.item ?? '') ? -1 : 1));
      break;
    case 'all in the middle':
      lines.splice(d.between(1, lines.length - 1), 0, all(records));
      break;
    case 'all at an edge':
      lines.splice(d.is(0.5) ? 0 : lines.length, 0, all(records));
      break;
    case 'groups below':
    case 'groups above':
    case 'groups and all':
    case 'all above groups': {
      const isAbove = shape === 'groups above' || shape === 'all above groups' || d.is(0.5);
      lines = byRegion.flatMap((g) => (isAbove ? [group(g), ...g.map(line)] : [...g.map(line), group(g)]));
      if (shape === 'groups and all') lines.splice(isAbove && d.is(0.5) ? 0 : lines.length, 0, all(records));
      if (shape === 'all above groups') lines.unshift(all(records));
      break;
    }
    case 'one group': {
      const at = d.below(byRegion.length);
      lines = byRegion.flatMap((g, i) => (i === at ? [...g.map(line), group(g)] : g.map(line)));
      break;
    }
    case 'each year':
      lines = years.flatMap((y) => {
        const own = records.filter((r) => r.year === y);
        const of = own.map(line);
        of.splice(d.below(of.length + 1), 0, { ...all(own), year: y });
        return of;
      });
      break;
    case 'each level':
      // As statistics are published: for each year the whole, its parts, and what these are made of.
      lines = years.flatMap((y) => {
        const own = records.filter((r) => r.year === y);
        const of = own.map(line);
        of.splice(d.below(of.length + 1), 0, { ...label(own, 'Level 1', name), year: y });
        const below = own.flatMap((r) => {
          const first = Math.round(r.value / look.step / 3) * look.step;
          return [first, r.value - first].map((value, i) =>
            line({ ...r, region: 'Level 2', item: `${r.item} ${i + 1}`, value }),
          );
        });
        return [...of, ...below];
      });
      break;
    case 'each item':
      lines.push(
        ...[...new Set(records.map((r) => r.item))].map((item) =>
          label(
            records.filter((r) => r.item === item),
            name,
            item,
          ),
        ),
      );
  }

  // The question. Rounded records add up as they stand in the file.
  const fn: MeasureFn = d.one(['sum', 'sum', 'sum', 'avg', 'max', 'count'] as const);
  const figure = (of: readonly Unit[]): string | null => {
    if (fn === 'count') return String(of.length);
    if (of.length === 0) return null;
    const total = sum(of, (r) => said(r.value));
    return fn === 'sum'
      ? String(total)
      : fn === 'max'
        ? String(Math.max(...of.map((r) => said(r.value))))
        : Number((total / of.length).toFixed(6)).toString();
  };
  const measures = [{ fn, ...(fn === 'count' ? {} : { column: 'Amount' }), as: 'f' }];
  const kinds = [
    'all',
    'all',
    ...(isFlat || isLevels ? [] : ['region']),
    ...(years.length > 1 ? ['year', 'in year'] : []),
  ];
  const kind = d.one(kinds);
  const sums = [...new Set(records.map((r) => r.item))].map((item) => {
    const own = records.filter((r) => r.item === item);
    return { ...(own[0] as Unit), value: sum(own, (r) => r.value) };
  });
  const parts = [shape, look.name, `"${name}"`, kind, fn];
  const year = d.one(records).year;
  const [question, truth]: [Omit<SheetQuery, 'table'>, (string | null)[][]] =
    kind === 'region'
      ? [
          { groupBy: ['Region'], measures },
          [
            ...byRegion.map((g) => [g[0]?.region ?? null, figure(g)]),
            // Whoever asks for each region gets that of all of them as the file has it, when it is one like the others.
            ...(shape === 'each item' && name !== '' ? [[name, figure(sums)]] : []),
          ],
        ]
      : kind === 'year'
        ? [
            { groupBy: ['Year'], measures },
            [...new Set(records.map((r) => r.year))].map((y) => [
              String(y),
              figure(records.filter((r) => r.year === y)),
            ]),
          ]
        : kind === 'in year'
          ? [
              { where: [{ field: 'Year', op: 'eq', value: year }], measures },
              [[figure(records.filter((r) => r.year === year))]],
            ]
          : [{ measures }, [[figure(records)]]];

  if (isLevels) question.where = [{ field: 'Region', op: 'eq', value: 'Level 1' }, ...(question.where ?? [])];
  // Whoever says at once that totals do not count has not said which rows are totals.
  if (d.is(0.15)) {
    question.totals = 'leave_out';
    parts.push('leave_out');
  }

  const columns: [string, (l: Line) => Content][] = [
    ...(years.length > 1 ? [['Year', (l: Line) => l.year] as [string, (l: Line) => Content]] : []),
    ...(isFlat ? [] : [['Region', (l: Line) => l.region] as [string, (l: Line) => Content]]),
    ['Item', (l) => l.item],
    ['Amount', (l) => said(sum(l.of, (r) => r.value))],
    ...(hasSecond
      ? [['Pieces', (l: Line) => sum(l.of, (r) => r.second)] as [string, (l: Line) => Content]]
      : []),
  ];
  const cells: Content[][] = [columns.map(([n]) => n), ...lines.map((l) => columns.map(([, of]) => of(l)))];
  const range = `A1:${letter(columns.length)}${cells.length}`;
  const made = { truth, parts, hasTotals: shape !== 'none' };
  if (d.is(0.5)) {
    const text = cells.map((r) =>
      r.map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : '')).join(';'),
    );
    return {
      ...made,
      bytes: Buffer.from(`${text.join('\n')}\n`),
      name: 'a.csv',
      query: { table: `Sheet1!${range}`, ...question },
    };
  }
  return {
    ...made,
    bytes: makeBook({ sheets: [{ name: 'Data', rows: cells }] }),
    name: 'a.xlsx',
    query: { table: `Data!${range}`, ...question },
  };
}
