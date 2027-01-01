import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { type RawFile, readRaw } from '../../../proto/src/schema.ts';
import { lookedExport } from '../support/phone-export.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { World } from './part.ts';
import { tripOf } from './parts/tasks.ts';

/**
 * What this daemon says on a kept installation, for the test `ReadsWhatIsSaid` of an app of another release: every answer
 * that has a type, and every event. Its form never changes, since a reader that was released long ago has to know it.
 */
export type Said = { route: string; body: JsonObject } | { event: JsonObject };

export const LATER = 'no part of this version does this yet';
const NO_VAULT_KEY = 'no device of the kept installation has a key of the vault yet';
/** The lock of the owner's apps (R-703). */
export const NO_LOCK = 'the lock of the apps is switched off in this build';
/** The module for Messages is left out of the kept installation, which plays the channel in its place. */
export const NO_MESSAGES =
  'the part for Messages is played here, and its orders come with the real one alone';
/** The routes that are not asked, each with its reason. */
export const UNASKED: Readonly<Record<string, string>> = {
  ...{ 'GET /lock': NO_LOCK, 'GET /lock/requests': NO_LOCK },
  'GET /text-orders': NO_MESSAGES,
  'GET /backup/relay': 'only where the computer is that of another person',
  'GET /restore/staging': 'only where the computer is that of another person',
  'GET /pair/status': 'only for a device that is not paired yet',
  'GET /secrets/once/{id}':
    'only while a coding agent waits for its sign-in in the own Mac of the bots, which is off',
  'GET /vault/items/{id}/envelope': NO_VAULT_KEY,
  'GET /vault/items/{id}/words': NO_VAULT_KEY,
  'GET /vault/locks': NO_VAULT_KEY,
};

const raw = readRaw(join(import.meta.dirname, '../../..'));
const { routes = {} } = raw['routes'] as RawFile;
const typed = Object.keys(routes).filter((route) => routes[route]?.response?.$ref !== undefined);
/** The routes that are read, and whose answer has a type. */
export const TYPED: readonly string[] = typed.filter((route) => route.startsWith('GET '));
/** The routes that do something, and whose answer has a type. */
export const DONE: readonly string[] = typed.filter((route) => !route.startsWith('GET '));
/** The events that stay. A live one goes over the stream alone, which that reader does not know. */
export const EVENTS: readonly string[] = Object.entries((raw['events'] as RawFile).events ?? {}).flatMap(
  ([type, { live }]) => (live === true ? [] : [type]),
);

const asPattern = (route: string): RegExp => new RegExp(`^${route.replaceAll(/\{\w+\}/g, '[^/]+')}$`);
const patterns = DONE.map((route) => ({ route, pattern: asPattern(route) }));

/** Keeps from now on what the daemon answers whenever this phone does something. */
export function listens(phone: ScriptedDevice): Said[] {
  const heard: Said[] = [];
  const call = phone.call.bind(phone);
  phone.call = async (method, path, ...more) => {
    const body = await call(method, path, ...more);
    const route = patterns.find(({ pattern }) => pattern.test(`${method} ${path}`))?.route;
    if (route !== undefined) heard.push({ route, body });
    return body;
  };
  return heard;
}

/** Every event since this daemon began. */
export async function allEvents({ d }: World): Promise<Said[]> {
  const said: Said[] = [];
  for (let after = 0; ;) {
    const page = await d.phone.call('GET', `/sync?after=${after}&epoch=${d.phone.epoch}`);
    said.push(...(page['events'] as JsonObject[]).map((event) => ({ event })));
    if (page['more'] !== true) return said;
    after = Number(page['next']);
  }
}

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
    'GET /threads/{id}/file': of('SELECT id FROM threads', (id) => `/threads/${id}/file`),
    'GET /messages/{id}/links': of(
      "SELECT id FROM messages WHERE role = 'bot'",
      (id) => `/messages/${id}/links`,
    ),
    'GET /devices/{id}/work': of('SELECT id FROM devices', (id) => `/devices/${id}/work`),
    'GET /views/{id}': of('SELECT id FROM views', (id) => `/views/${id}`),
    'GET /views/{id}/revs': of('SELECT id FROM views', (id) => `/views/${id}/revs`),
    'GET /imports/{id}': of('SELECT id FROM imports', (id) => `/imports/${id}`),
    'GET /imports/{id}/list': of('SELECT id FROM imports', (id) => `/imports/${id}/list`),
    'GET /exports/preview': ['/exports/preview?space=personal'],
    'GET /exports/{id}': of('SELECT id FROM exports', (id) => `/exports/${id}`),
    'GET /bots/{slug}/share': ['/bots/travel/share'],
    'GET /home/file': [`/home/file?path=${soul}`],
    'GET /home/history': [`/home/history?path=${soul}`],
    'GET /library/files': ['/library/files?space=personal'],
    'GET /folders': ['/folders?space=personal'],
    'GET /tasks/{bot}': ['/tasks/primary'],
    'GET /tasks/{bot}/{name}': [await tripOf(w)],
    'GET /vault/items/{id}': of(
      "SELECT id FROM vault_items WHERE state <> 'removed'",
      (id) => `/vault/items/${id}`,
    ),
    'GET /calls/{id}/text': of('SELECT call_id AS id FROM call_talks', (id) => `/calls/${id}/text`),
    'GET /vault/keys': ['/vault/keys?nonce=kept'],
    'GET /trackers/{space}/{slug}': ['/trackers/personal/answers'],
    'GET /systems/{bot}/{slug}': ['/systems/primary/counter'],
    'GET /systems/{bot}/{slug}/pages/{page}': ['/systems/primary/counter/pages/book'],
    'GET /records/{id}/history': of('SELECT id FROM records', (id) => `/records/${id}/history`),
    'GET /wiki/{space}': ['/wiki/work'],
    'GET /wiki/{space}/pages/{id}': of('SELECT id FROM wiki_pages', (id) => `/wiki/work/pages/${id}`),
    'GET /wiki/{space}/sources/{id}': of('SELECT id FROM wiki_sources', (id) => `/wiki/work/sources/${id}`),
    'GET /entities': ['/entities?space=personal'],
    'GET /meetings/{id}': of('SELECT id FROM meetings', (id) => `/meetings/${id}`),
    // Of everybody with two addresses, what a split would make of the first of them.
    'GET /entities/{id}/parts': d
      .rows(
        `SELECT e.id, iif(h.type = 'object', h.value ->> '$.value', h.value) AS handle
         FROM entities e, json_each(e.handles) h
         WHERE e.kind = 'person' AND e.merged_into IS NULL AND h.key = 0 AND json_array_length(e.handles) > 1`,
      )
      .map((r) => `/entities/${String(r['id'])}/parts?handles=${q(JSON.stringify([r['handle']]))}`),
    'GET /ways': ['/ways?space=personal'],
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
      // The one answer that may take longer than a request lasts.
      const body =
        route === 'GET /exports/preview'
          ? ((await lookedExport(w.d.phone, 'personal')) as unknown as JsonObject)
          : await w.d.phone.call('GET', path);
      said.push({ route, body });
      const { events } = body;
      if (Array.isArray(events)) said.push(...events.map((event) => ({ event: event as JsonObject })));
    }
  }
  return said;
}
