import '../support/not-the-owners.ts';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Block, Json, JsonObject, View } from '@xinu/proto';
import type { CheckContext } from '../../src/views/check.ts';
import { OFFERED, nodeOf } from '../../src/views/form.ts';
import type { SourceRows } from '../../src/views/source-query.ts';

const ROOT = join(import.meta.dirname, '../../..');

export interface Fixture {
  file: string;
  example: number;
  name: string;
  wish: string;
  bot: string;
  now: string;
  by?: 'engine';
  view: View;
}

/** The drawn views, as the host stores them. */
export const fixtures: Fixture[] = readdirSync(join(ROOT, 'tools/fixtures/views'))
  .filter((f) => /^\d\d.*\.json$/.test(f))
  .map((file) => ({
    file,
    ...(JSON.parse(readFileSync(join(ROOT, 'tools/fixtures/views', file), 'utf8')) as Omit<Fixture, 'file'>),
  }));

export const fixture = (start: string): Fixture => {
  const found = fixtures.find((f) => f.file.startsWith(start));
  if (found === undefined) throw new Error(`no fixture ${start}`);
  return found;
};

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A view without what code has worked out beside the rules. */
export function bare(v: Json): Json {
  if (Array.isArray(v)) return v.map(bare);
  if (!isObject(v)) return v;
  const worked = 'rule' in v ? ['result', 'total', 'missing'] : [];
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => !worked.includes(k))
      .map(([k, x]) => [k, bare(x)]),
  );
}
export const bareView = (view: View): View => bare(view as unknown as Json) as unknown as View;

let made = 0;
/** A view with these blocks. A block without an id is called after its type. */
export function viewOf(blocks: object[], more: object = {}): View {
  made++;
  return {
    v: 1,
    id: `vw_01JZ1${String(made).padStart(21, '0')}`,
    rev: 1,
    title: 'A view',
    ...more,
    blocks: blocks.map((b) => ({ id: (b as { type: string }).type, ...b })) as unknown as Block[],
  };
}

export const read = (name: string): Json => JSON.parse(readFileSync(join(ROOT, name), 'utf8')) as Json;
export const pathOf = (name: string): string => join(ROOT, name);

const SOURCES = nodeOf('Source').properties?.['name']?.enum ?? [];

/** A source with these rows, whose rows a tap may change. A title and an end stand in a list, the rest are cells. */
export function sourceOf(rows: readonly Record<string, Json>[], holds = ['title', 'end']): SourceRows {
  return {
    ...{ holds: holds as SourceRows['holds'], writes: true },
    fields: [...new Set(rows.flatMap((r) => Object.keys(r).filter((k) => k !== 'id' && !holds.includes(k))))],
    rows: rows.map((r) => ({
      title: '',
      ...Object.fromEntries(Object.entries(r).filter(([k]) => k === 'id' || holds.includes(k))),
      cells: Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'id' && !holds.includes(k))),
    })) as unknown as SourceRows['rows'],
  };
}

/** What stands around a check in these tests: every kind is drawn and every source is there, with no rows of its own. */
export function context(more: Partial<CheckContext> = {}): CheckContext {
  return {
    ...{ id: 'vw_01JZ0000000000000000000099', rev: 1, by: 'bot', bot: { id: 'ledger', name: 'Ledger' } },
    ...{ now: 1_804_757_880_000, today: '2027-03-11', zone: 'UTC', untrusted: false, last: false },
    drawn: new Set([...OFFERED, 'left_out']),
    picture: () => true,
    rows: ({ name }) => (SOURCES.includes(name) ? sourceOf([]) : null),
    ...more,
  };
}

/** The same value with its fields in the order of their names. */
export function sorted(v: Json): Json {
  if (Array.isArray(v)) return v.map(sorted);
  if (!isObject(v)) return v;
  return Object.fromEntries(
    Object.entries(v)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => [k, sorted(x)]),
  );
}

/** A table of sums that stand on one another: `of` gives what the sum at a place is of, from the first column on. */
const sums = (count: number, of: (i: number) => number[], rows: number, first: object): View =>
  viewOf([
    { type: 'stat', id: 'all', value: { rule: 'sum', of: { block: 't', field: `c${count}` } } },
    {
      ...{ type: 'table', id: 't', sort: `c${count}`, total: [`c${count}`] },
      columns: [
        { key: 'c0', title: 'Price', kind: 'number' },
        ...Array.from({ length: count }, (_, i) => ({
          ...{ key: `c${i + 1}`, title: `Sum ${i + 1}`, kind: 'sum' },
          of: of(i + 1).map((k) => `c${k}`),
        })),
      ],
      rows: Array.from({ length: rows }, () => ({ cells: first })),
    },
  ]);
/** Ten sums, each of the one before it, named twelve times. */
export const TWELVE_TIMES = sums(10, (i) => Array.from({ length: 12 }, () => i - 1), 3, { c0: 0 });
/** Ten sums, each of every column before it. */
export const allBefore = (rows: number): View =>
  sums(10, (i) => Array.from({ length: i }, (_, k) => k), rows, { c0: 0 });
/** Eleven sums, each of all the others. */
export const EACH_OTHER = sums(
  11,
  (i) => Array.from({ length: 11 }, (_, k) => k + 1).filter((k) => k !== i),
  3,
  {
    c0: 1,
    c1: 5,
  },
);
