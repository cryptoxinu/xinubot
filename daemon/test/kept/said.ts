import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { type RawFile, readRaw } from '../../../proto/src/schema.ts';
import type { World } from './part.ts';
import { tripOf } from './parts/tasks.ts';
import { PAGE, historyOf } from './parts/trackers.ts';

/**
 * What this daemon says on a kept installation, for the test `ReadsWhatIsSaid` of an app of another release: every answer
 * that has a type, and every event. Its form never changes, since a reader that was released long ago has to know it.
 */
export type Said = { route: string; body: JsonObject } | { event: JsonObject };

export const LATER = 'no part of this version does this yet';
/** The routes that are not asked, each with its reason. */
export const UNASKED: Readonly<Record<string, string>> = {
  'GET /pair/status': 'only for a device that is not paired yet',
  'GET /extensions': LATER,
};

/** The routes that are read, and whose answer has a type. */
const { routes = {} } = readRaw(join(import.meta.dirname, '../../..'))['routes'] as RawFile;
export const TYPED: readonly string[] = Object.entries(routes).flatMap(([route, { response }]) =>
  route.startsWith('GET ') && response?.$ref !== undefined ? [route] : [],
);

const q = encodeURIComponent;

/** One path of each route with every id that the installation has for it. */
async function knownPaths(w: World): Promise<Record<string, string[]>> {
  const { d } = w;
  const ids = (sql: string): string[] => d.rows(sql).map((r) => String(r['id']));
  const of = (sql: string, path: (id: string) => string): string[] => ids(sql).map(path);
  const soul = q('bots/travel/SOUL.md');
  return {
    'GET /sync': [`/sync?after=${d.phone.cursor}&epoch=${d.phone.epoch}`],
    'GET /state': ['/state?after=0'],
    'GET /threads/{id}/events': of('SELECT id FROM threads', (id) => `/threads/${id}/events`),
    'GET /imports/{id}': of('SELECT id FROM imports', (id) => `/imports/${id}`),
    'GET /devices/{id}/work': of('SELECT id FROM devices', (id) => `/devices/${id}/work`),
    'GET /views/{id}': of('SELECT id FROM views', (id) => `/views/${id}`),
    'GET /home/file': [`/home/file?path=${soul}`],
    'GET /home/history': [`/home/history?path=${soul}`],
    'GET /tasks/{bot}': ['/tasks/primary'],
    'GET /tasks/{bot}/{name}': [await tripOf(w)],
    'GET /trackers/{space}/{slug}': [PAGE],
    'GET /records/{id}/history': [await historyOf(w)],
    'GET /models': ['/models?provider=fake&spaces=personal'],
    'GET /models/picker': ['/models/picker?scope=everyone', '/models/picker?scope=bot&id=travel'],
  };
}

/** A route with an id in it needs an entry above. Without one the daemon would be asked for the id `{id}`. */
export function pathsOf(route: string, known: Readonly<Record<string, string[]>>): string[] {
  const plain = route.slice('GET '.length);
  const paths = known[route] ?? (plain.includes('{') ? undefined : [plain]);
  if (paths === undefined) throw new Error(`no path for ${route}: say in said.ts where its ids are`);
  return paths;
}

export async function whatIsSaid(w: World): Promise<Said[]> {
  const known = await knownPaths(w);
  const said: Said[] = [];
  for (const route of TYPED.filter((x) => UNASKED[x] === undefined)) {
    for (const path of pathsOf(route, known)) {
      const body = await w.d.phone.call('GET', path);
      said.push({ route, body });
      const { events } = body;
      if (Array.isArray(events)) said.push(...events.map((event) => ({ event: event as JsonObject })));
    }
  }
  return said;
}
