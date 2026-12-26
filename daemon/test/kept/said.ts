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
const NO_VAULT_KEY = 'no device of the kept installation has a key of the vault yet';
/** The routes that are not asked, each with its reason. */
export const UNASKED: Readonly<Record<string, string>> = {
  'GET /pair/status': 'only for a device that is not paired yet',
  'GET /imports/{id}': 'the kept installation has no import',
  'GET /extensions': LATER,
  'GET /vault/items/{id}/envelope': NO_VAULT_KEY,
  'GET /vault/items/{id}/words': NO_VAULT_KEY,
  'GET /vault/locks': NO_VAULT_KEY,
};

/** The routes that are read, and whose answer has a type. */
const { routes = {} } = readRaw(join(import.meta.dirname, '../../..'))['routes'] as RawFile;
export const TYPED: readonly string[] = Object.entries(routes).flatMap(([route, { response }]) =>
  route.startsWith('GET ') && response?.$ref !== undefined ? [route] : [],
);

const q = encodeURIComponent;

/** One path of each route with every id that the installation has for it. */
async function pathsOf(w: World): Promise<Record<string, string[]>> {
  const { d } = w;
  const ids = (sql: string): string[] => d.rows(sql).map((r) => String(r['id']));
  const of = (sql: string, path: (id: string) => string): string[] => ids(sql).map(path);
  const soul = q('bots/travel/SOUL.md');
  return {
    'GET /sync': [`/sync?after=${d.phone.cursor}&epoch=${d.phone.epoch}`],
    'GET /state': ['/state?after=0'],
    'GET /threads/{id}/events': of('SELECT id FROM threads', (id) => `/threads/${id}/events`),
    'GET /devices/{id}/work': of('SELECT id FROM devices', (id) => `/devices/${id}/work`),
    'GET /views/{id}': of('SELECT id FROM views', (id) => `/views/${id}`),
    'GET /home/file': [`/home/file?path=${soul}`],
    'GET /home/history': [`/home/history?path=${soul}`],
    'GET /tasks/{bot}': ['/tasks/primary'],
    'GET /tasks/{bot}/{name}': [await tripOf(w)],
    'GET /vault/items/{id}': of(
      "SELECT id FROM vault_items WHERE state <> 'removed'",
      (id) => `/vault/items/${id}`,
    ),
    'GET /vault/keys': ['/vault/keys?nonce=kept'],
    'GET /trackers/{space}/{slug}': [PAGE],
    'GET /records/{id}/history': [await historyOf(w)],
    'GET /models': ['/models?provider=fake&spaces=personal'],
    'GET /models/picker': ['/models/picker?scope=everyone', '/models/picker?scope=bot&id=travel'],
  };
}

export async function whatIsSaid(w: World): Promise<Said[]> {
  const paths = await pathsOf(w);
  const said: Said[] = [];
  for (const route of TYPED.filter((x) => UNASKED[x] === undefined)) {
    for (const path of paths[route] ?? [route.slice('GET '.length)]) {
      const body = await w.d.phone.call('GET', path);
      said.push({ route, body });
      const { events } = body;
      if (Array.isArray(events)) said.push(...events.map((event) => ({ event: event as JsonObject })));
    }
  }
  return said;
}
