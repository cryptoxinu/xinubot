import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Block, Json, JsonObject, View } from '@xinu/proto';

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
