import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Block, Json, JsonObject, View } from '@xinu/proto';
import type { CheckContext } from '../../src/views/check.ts';
import { OFFERED } from '../../src/views/form.ts';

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

/** The thirteen drawn views, as the host stores them. */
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
  const worked = 'rule' in v && 'of' in v ? ['result', 'total', 'missing'] : [];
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

const SOURCES: readonly string[] = ['reminders', 'calendar', 'tracker', 'today', 'task', 'system', 'state'];

/** What stands around a check in these tests: every kind is drawn and every source is there, with no rows of its own. */
export function context(more: Partial<CheckContext> = {}): CheckContext {
  return {
    ...{ id: 'vw_01JZ0000000000000000000099', rev: 1, by: 'bot', bot: { id: 'ledger', name: 'Ledger' } },
    ...{ now: 1_804_757_880_000, today: '2027-03-11', zone: 'UTC', untrusted: false, last: false },
    drawn: new Set([...OFFERED, 'left_out']),
    picture: () => true,
    rows: ({ name }) => (SOURCES.includes(name) ? [] : null),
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
