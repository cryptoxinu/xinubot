import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type JsonObject, ROUTES, type RouteId, type RouteInfo } from '@xinu/proto';

const PLACES: Record<string, string> = {
  ...{ sha: 'ab'.repeat(32), key: 'roster', name: 'a-key', hook: 'a-hook' },
  ...{ bot: 'primary', space: 'work', slug: 'a-slug', leaseId: 'lse_1' },
};
const QUERIES: Partial<Record<RouteId, string>> = {
  'GET /sync': '?after=0&epoch=1',
  'GET /state': '?after=0',
};

/** Every route of the inventory with an address that names something. */
export const ALL = (Object.entries(ROUTES) as [RouteId, RouteInfo][]).map(([id, route]) => ({
  ...{ id, route },
  path:
    route.path.replace(/\{(\w+)\}/g, (_, name: string) => PLACES[name] ?? 'some-id') + (QUERIES[id] ?? ''),
}));

interface Schema {
  routes: Record<string, { request?: { $ref?: string } }>;
}
const read = (path: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../../../proto', path), 'utf8'));
const samples = new Map(
  (read('fixtures/types.json') as { type: string; value: JsonObject }[]).map((s) => [s.type, s.value]),
);
/** A value of a type of the protocol, from the fixtures. */
export const sample = <T>(type: string): T => structuredClone(samples.get(type)) as T;
const schema = read('schema/routes.json') as Schema;

/** A body that fits the schema of the route, from the fixtures. Null: the route takes none. */
export function sampleBody(id: RouteId): JsonObject | null {
  const name = schema.routes[id]?.request?.$ref?.split('/').at(-1);
  return name === undefined ? null : { ...samples.get(name) };
}
