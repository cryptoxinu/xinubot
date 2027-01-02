import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADDITIONS } from '../../gen/ts/additions.ts';
import type { JsonObject } from '../../gen/ts/index.ts';
import { ROUTES } from '../../gen/ts/index.ts';
import { type Addition, additionsOf } from '../../src/additions.ts';
import { type Node, type RawFile, buildSchema, readRaw } from '../../src/schema.ts';
import { NotYetThere, asOf, routeOf } from '../../src/since.ts';
import { PROTOCOL } from '../../src/wire.ts';
import { ROOT } from '../helpers.ts';

const SAY = 'POST /threads/{id}/messages';

/** The committed schema after a change, as its additions. */
function after(change: (defs: Record<string, Node>, routes: NonNullable<RawFile['routes']>) => void) {
  const raw = structuredClone(readRaw(ROOT));
  const files = Object.values(raw) as RawFile[];
  const defs = Object.assign({}, ...files.map((f) => f.$defs ?? {})) as Record<string, Node>;
  change(defs, (raw['routes'] as RawFile).routes ?? {});
  return additionsOf(buildSchema(raw));
}
const fieldOf = (defs: Record<string, Node>, type: string): Record<string, Node> =>
  (defs[type] ?? assert.fail(type)).properties ?? assert.fail(type);

test('since.table: each mark that a request can reach is a row with its way', () => {
  const found = after((defs, routes) => {
    fieldOf(defs, 'MessageRequest')['mood'] = {
      type: 'string',
      enum: ['a', 'b'],
      'x-since': 2,
      'x-valuesSince': { b: 3 },
    };
    fieldOf(defs, 'TextBlock')['tone'] = { type: 'boolean', 'x-since': 2 };
    fieldOf(defs, 'StreamPresence')['place'] = { type: 'boolean', 'x-since': 2 };
    fieldOf(defs, 'TasksQuery')['kind'] = { type: 'string', maxLength: 5, 'x-since': 2 };
    const health = routes['GET /health'];
    if (health !== undefined) health['x-since'] = 2;
  });
  const of = (route: string): Addition[] => found.filter((a) => a.route === route);
  assert.deepEqual(of(SAY), [
    { route: SAY, at: ['blocks', '[]', 'type=text', 'tone'], since: 2 },
    { route: SAY, at: ['mood'], since: 2 },
    { route: SAY, at: ['mood'], is: 'b', since: 3 },
  ]);
  assert.deepEqual(of('WS /stream'), [{ route: 'WS /stream', at: ['place'], since: 2 }]);
  assert.deepEqual(of('GET /tasks'), [{ route: 'GET /tasks', at: ['kind'], since: 2 }]);
  assert.deepEqual(of('GET /health'), [{ route: 'GET /health', at: [], since: 2 }]);
});

test('since.committed: nothing that ships is newer than the protocol of this version', () => {
  assert.ok(ADDITIONS.every((a) => a.since > 1 && a.since <= PROTOCOL.max));
});

test('since.as_of: a field goes for an older daemon alone, and a value or a route is refused', () => {
  const additions: Addition[] = [
    { route: SAY, at: ['blocks', '[]', 'type=image', 'caption'], since: 2 },
    { route: SAY, at: ['when'], since: 2 },
    { route: SAY, at: ['when'], is: 'tonight', since: 2 },
    { route: SAY, at: ['blocks', '[]', 'type'], is: 'song', since: 3 },
    { route: 'GET /features', at: [], since: 2 },
  ];
  const of = (type: string): JsonObject => ({ type, caption: 'A' });
  const body: JsonObject = { blocks: [of('image'), of('table'), null], when: 'now' };
  assert.deepEqual(asOf(1, SAY, body, additions), { blocks: [{ type: 'image' }, of('table'), null] });
  assert.deepEqual(asOf(2, SAY, body, additions), body);
  assert.equal(asOf(3, SAY, body, additions), body);
  assert.equal(asOf(1, 'POST /threads', body, additions), body);
  assert.throws(() => asOf(1, SAY, { when: 'tonight' }, additions), { name: 'NotYetThere', since: 2 });
  assert.throws(() => asOf(2, SAY, { blocks: [of('song')] }, additions), NotYetThere);
  assert.throws(() => asOf(1, 'GET /features', {}, additions), NotYetThere);
});

test('since.route: words win over places that hold anything', () => {
  const all = [...Object.keys(ROUTES), 'POST /threads/all'];
  assert.equal(routeOf('POST', '/threads/all', all), 'POST /threads/all');
  assert.equal(routeOf('GET', '/threads/thr_1/events?before=a/b', all), 'GET /threads/{id}/events');
  assert.equal(routeOf('GET', '/threads//events', all), null);
  assert.equal(routeOf('GET', '/nowhere', all), null);
});
