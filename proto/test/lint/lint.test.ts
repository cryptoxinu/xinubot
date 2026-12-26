import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintSchema } from '../../src/lint.ts';
import { type RawSchema, readRaw } from '../../src/schema.ts';
import { ROOT } from '../helpers.ts';

type Tree = Record<string, unknown>;

/** The committed schema with one value set, or removed when it is undefined. */
function withChange(path: readonly string[], value: unknown, max?: number): string[] {
  const raw = structuredClone(readRaw(ROOT)) as unknown as Tree;
  let at = raw;
  for (const key of path.slice(0, -1)) at = (at[key] ??= {}) as Tree;
  const last = path.at(-1) ?? '';
  if (value === undefined) delete at[last];
  else at[last] = value;
  return lintSchema(raw as unknown as RawSchema, max).map((p) => p.rule);
}

const object = (properties: Tree, extra: Tree = {}): Tree => ({
  type: 'object',
  additionalProperties: false,
  required: [],
  properties,
  ...extra,
});
const common = (node: unknown): string[] => withChange(['common', '$defs', 'Extra'], node);
const signing = (node: unknown): string[] => withChange(['signing', '$defs', 'Extra'], node);

test('the committed schema is clean', () => {
  assert.deepEqual(lintSchema(readRaw(ROOT)), []);
});

test('each operation of the helper says whether it changes something', () => {
  assert.ok(withChange(['helper', 'methods', 'files.move', 'changes'], undefined).includes('method-changes'));
});

test('each rule on types refuses its case', () => {
  const cases: [string, string[]][] = [
    ['type-refused', common({ type: 'null' })],
    ['either-place', common(object({ a: { anyOf: [{ type: 'string' }, { type: 'number' }] } }))],
    ['either-members', common({ anyOf: [{ type: 'string' }] })],
    ['either-members', common({ anyOf: [{ type: 'number' }, { type: 'integer' }] })],
    ['closed-has-fraction', signing(object({ amount: { type: 'number' } }))],
    ['type-refused', common({ type: ['string', 'null'] })],
    ['keyword-refused', common({ type: 'string', format: 'date' })],
    ['keyword-refused', common({ allOf: [], type: 'string' })],
    ['object-open', common({ type: 'object', required: [], properties: {} })],
    ['object-inline', common(object({ inner: object({}) }))],
    ['required-unknown', common(object({}, { required: ['gone'] }))],
    ['field-name', common(object({ snake_case: { type: 'string' } }))],
    ['ref-unknown', common({ $ref: '#/$defs/Nowhere' })],
    ['ref-cycle', common(object({ next: { $ref: '#/$defs/Extra' } }))],
    ['choice', common(object({ a: { type: 'string' } }, { 'x-exactlyOne': ['a', 'gone'] }))],
    ['choice', common(object({ a: { type: 'string' } }, { 'x-exactlyOne': ['a'] }))],
    [
      'choice',
      common(
        object(
          { a: { type: 'string' }, b: { type: 'string' } },
          { required: ['a'], 'x-exactlyOne': ['a', 'b'] },
        ),
      ),
    ],
    ['array-without-items', common({ type: 'array' })],
    ['enum-values', common({ type: 'string', enum: ['a', 'a'] })],
    ['pattern-invalid', common({ type: 'string', pattern: '^($', examples: ['x'] })],
    ['pattern-open', common({ type: 'string', pattern: 'x', examples: ['x'] })],
    ['pattern-example', common({ type: 'string', pattern: '^x$', examples: ['y'] })],
    ['union-inline', common({ oneOf: [{ type: 'string' }] })],
    ['const-value', common({ const: 0.5 })],
    ['type-name', withChange(['common', '$defs', 'extra'], { type: 'string' })],
    ['name-twice', withChange(['common', '$defs', 'ApprovalBody'], object({}))],
    ['file-key', withChange(['common', 'extra'], {})],
  ];
  for (const [rule, found] of cases) assert.ok(found.includes(rule), `${rule}: ${found.join(', ')}`);
});

test('a signed body has limits and uses only signed types', () => {
  assert.ok(signing(object({ text: { type: 'string' } })).includes('request-unbounded'));
  assert.ok(
    signing(object({ list: { type: 'array', items: { type: 'integer' } } })).includes('request-unbounded'),
  );
  const pattern = { type: 'string', maxLength: 5, pattern: '^x$', examples: ['x'] };
  assert.ok(signing(object({ text: pattern })).includes('closed-has-pattern'));
  assert.ok(signing(object({ labels: { $ref: 'common.json#/$defs/Labels' } })).includes('closed-uses-open'));
});

test('each rule on routes, cards and tables refuses its case', () => {
  const route = (id: string, key: string, value: unknown): string[] =>
    withChange(['routes', 'routes', id, key], value);
  const cases: [string, string[]][] = [
    ['route-auth', route('GET /snapshot', 'auth', 'anyone')],
    ['route-method', route('GET /snapshot', 'mutation', true)],
    ['mutation-client-op', route('POST /threads', 'mutation', false)],
    ['mutation-client-op', withChange(['routes', '$defs', 'WikiTripPage', 'required'], ['kind', 'title'])],
    ['route-approval-key', route('POST /threads', 'approvalKey', ['wish'])],
    ['request-unbounded', route('POST /hooks/{hook}', 'request', { 'x-json': true })],
    ['request-unbounded', route('POST /hooks/{hook}', 'request', { $ref: 'common.json#/$defs/JsonObject' })],
    ['size-value', route('POST /hooks/{hook}', 'request', { 'x-json': true, 'x-maxSize': 0 })],
    ['size-value', common({ $ref: '#/$defs/Slug', 'x-maxSize': 5 })],
    ['size-value', signing(object({ target: { $ref: 'common.json#/$defs/JsonObject', 'x-maxSize': 5 } }))],
    ['route-name', withChange(['routes', 'routes', 'GET snapshot'], { auth: 'device', mutation: false })],
    ['card-kinds-differ', withChange(['cards', 'cards', 'notice'], undefined)],
    ['mark-missing', withChange(['store', 'tables', 'threads', 'columns', 'title', 'mark'], undefined)],
    ['column-type', withChange(['store', 'tables', 'threads', 'columns', 'title', 'type'], 'date')],
    ['table-created-at', withChange(['store', 'tables', 'threads', 'columns', 'created_at'], undefined)],
    ['key-column', withChange(['store', 'tables', 'threads', 'primaryKey'], ['gone'])],
    ['fts-source', withChange(['store', 'fts', 'messages_fts', 'columns'], ['gone'])],
    ['path-tools', withChange(['store', 'paths', 'blobs/', 'tools'], 'all')],
  ];
  for (const [rule, found] of cases) assert.ok(found.includes(rule), `${rule}: ${found.join(', ')}`);
});

test('what is new says since when, and only where an older daemon can do without it', () => {
  const field = (type: string, node: Tree, max = 2): string[] =>
    withChange(['routes', '$defs', type, 'properties', 'mood'], { type: 'boolean', ...node }, max);
  assert.deepEqual(field('ThreadRequest', { 'x-since': 2 }), []);
  const cases: [string, string[]][] = [
    ['since-value', field('ThreadRequest', { 'x-since': 1 })],
    ['since-value', field('ThreadRequest', { 'x-since': 2.5 })],
    ['since-value', field('ThreadRequest', { 'x-since': 3 })],
    // It says which versions there are, before anybody knows the other's.
    ['since-place', field('HelloRequest', { 'x-since': 2 })],
    ['since-place', withChange(['routes', '$defs', 'ThreadRequest', 'properties', 'bot', 'x-since'], 2, 2)],
    ['since-place', withChange(['common', '$defs', 'Slug', 'x-since'], 2, 2)],
    [
      'since-place',
      withChange(
        ['signing', '$defs', 'ApprovalBody', 'properties', 'mood'],
        { type: 'boolean', 'x-since': 2 },
        2,
      ),
    ],
    [
      'since-place',
      withChange(['common', '$defs', 'Extra'], { type: 'string', enum: ['a'], 'x-valuesSince': { b: 2 } }, 2),
    ],
  ];
  for (const [rule, found] of cases) assert.ok(found.includes(rule), `${rule}: ${found.join(', ')}`);
  const value = { type: 'string', enum: ['a', 'b'], 'x-valuesSince': { b: 2 } };
  assert.deepEqual(withChange(['common', '$defs', 'Extra'], value, 2), []);
  assert.deepEqual(withChange(['routes', 'routes', 'GET /health', 'x-since'], 2, 2), []);
});
