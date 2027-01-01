import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { CONTENT, FORM, WHOLE, inContent } from '../../src/redact/content.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import type { Opening } from '../../src/runtime/session.ts';
import type { StoredStep } from '../../src/runtime/context.ts';
import type { StoredCall, StoredResult } from '../../src/tools/stored.ts';

const DIR = new URL('../../../proto/schema/', import.meta.url);
type Schema = Record<string, unknown>;
const FILES = new Map(
  readdirSync(DIR).map((f) => [f, JSON.parse(readFileSync(new URL(f, DIR), 'utf8')) as Schema]),
);
const isObject = (v: unknown): v is Schema => typeof v === 'object' && v !== null && !Array.isArray(v);

function resolved(file: string, ref: string): { file: string; id: string; schema: unknown } {
  const [name = '', path = ''] = ref.split('#');
  const target = name === '' ? file : (name.split('/').at(-1) ?? '');
  const schema = path
    .split('/')
    .slice(1)
    .reduce<unknown>((v, k) => (isObject(v) ? v[k] : undefined), FILES.get(target));
  return { file: target, id: `${target}#${path}`, schema };
}
const PARTS = ['oneOf', 'anyOf', 'allOf'] as const;
const OF_A_ROW = /(?:Id|Key|Sha256|Slug|Millis|Digest)$/;

/** Whether a field can hold any text, or anything at all. A list of values or the id of a row holds none. */
function isFree(file: string, s: unknown): boolean {
  if (!isObject(s)) return false;
  if (typeof s['$ref'] === 'string') {
    if (OF_A_ROW.test(s['$ref'])) return false;
    const to = resolved(file, s['$ref']);
    return isFree(to.file, to.schema);
  }
  if (s['enum'] !== undefined || s['const'] !== undefined) return false;
  const types = [s['type']].flat();
  if (types.includes('string')) return s['pattern'] === undefined;
  if (types.includes('array') && isFree(file, s['items'])) return true;
  if (types.includes('object') && s['properties'] === undefined) return true;
  return PARTS.some((k) => ((s[k] ?? []) as unknown[]).some((x) => isFree(file, x)));
}

/** Every field with a text of its own, from what a thread stores and sends, with where it stands. */
function freeFields(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const done = new Set<string>();
  const walk = (file: string, s: unknown, where: string): void => {
    if (Array.isArray(s)) return s.forEach((x) => walk(file, x, where));
    if (!isObject(s)) return;
    if (typeof s['$ref'] === 'string') {
      const to = resolved(file, s['$ref']);
      if (!done.has(to.id)) {
        done.add(to.id);
        walk(to.file, to.schema, to.id);
      }
    }
    for (const [name, field] of Object.entries((s['properties'] ?? {}) as Schema)) {
      if (isFree(file, field)) out.set(name, [...(out.get(name) ?? []), where]);
      walk(file, field, where);
    }
    for (const k of [...PARTS, 'items', 'additionalProperties']) walk(file, s[k], where);
  };
  for (const file of ['events.json', 'cards.json', 'views.json'])
    for (const part of ['$defs', 'events'])
      for (const [name, s] of Object.entries((FILES.get(file)?.[part] ?? {}) as Schema))
        walk(file, s, `${file}#${name}`);
  return out;
}

test('content.fields: each field of an event, a card or a screen is content or form, and none is both', () => {
  const fields = freeFields();
  assert.ok(fields.size > 100, String(fields.size));
  const isSaid = (name: string): boolean =>
    CONTENT.has(name) || WHOLE.has(name) || [...WHOLE].some((w) => w.endsWith(`.${name}`));
  const open = [...fields].filter(([name]) => !isSaid(name) && !FORM.has(name));
  assert.deepEqual(open, [], 'give each a place in src/redact/content.ts');
  assert.deepEqual(
    [...FORM].filter((name) => CONTENT.has(name) || WHOLE.has(name)),
    [],
  );
});

test('content.find: the quotation and meeting notes are read, while the kind, id and line counts stay', () => {
  const visitor = { text: () => 'GONE', key: (s: string) => s, numbers: true };
  const card = {
    findId: 'fnd_1',
    kind: 'meeting',
    quote: 'Meet upstairs',
    lines: ['With the team', 'Room 2'],
  };
  assert.deepEqual(inContent(card, visitor), { ...card, quote: 'GONE', lines: ['GONE', 'GONE'] });
  assert.deepEqual(inContent({ lines: 1234 }, visitor), { lines: 1234 });
});

test('content.ready: the name that rebuilds a view stays, while its words and raw input are read', () => {
  const view = { ready: 'money', title: 'Money', blocks: [{ type: 'text', text: 'Savings' }] };
  const visitor = { text: () => 'GONE', key: (s: string) => s };
  assert.ok(FORM.has('ready'));
  assert.deepEqual(inContent(view, visitor), {
    ready: 'money',
    title: 'GONE',
    blocks: [{ type: 'text', text: 'GONE' }],
  });
  assert.deepEqual(inContent({ args: { ready: 'Savings' } }, visitor), { args: { ready: 'GONE' } });
});

/** What a run keeps of its steps has no schema. A field that is added there does not compile until it stands here. */
type Place = 'content' | 'form' | 'number' | 'record';
const STEP: Record<keyof StoredStep, Place> = {
  ...{ v: 'number', sessionId: 'form', ref: 'record', input: 'record', through: 'number', notes: 'content' },
  ...{ alone: 'number', output: 'record', reason: 'form', aside: 'form', size: 'record' },
  ...{ holds: 'form', declined: 'record', expired: 'number' },
};
const CALL: Record<keyof StoredCall | keyof StoredCall['call'], Place> = {
  ...{ v: 'number', callId: 'form', call: 'record', wait: 'record', result: 'record', late: 'form' },
  ...{ name: 'form', operation: 'form', args: 'content', left: 'content', asked: 'form', made: 'record' },
  inputStarted: 'number',
};
const RESULT: Record<keyof StoredResult, Place> = {
  ...{ content: 'record', isError: 'number', origin: 'form', labels: 'record', code: 'form' },
  ...{ unsupported: 'record', full: 'form', holds: 'form', ends: 'number' },
  stands: 'content',
};
const OPENING: Record<keyof Opening, Place> = {
  ...{ v: 'number', notes: 'content', words: 'record', entries: 'record', holds: 'form' },
};

test('content.steps: the same for what a run keeps of its steps', () => {
  const seen = (record: Record<string, Place>, whole: JsonObject): string[] => {
    const out = inContent(whole, { text: () => 'GONE', key: (s) => s }) as Record<string, Json>;
    return Object.keys(record).filter((k) => k in out && JSON.stringify(out[k]).includes('GONE'));
  };
  const said = (record: Record<string, Place>): string[] =>
    Object.keys(record).filter((k) => record[k] === 'content');
  const step = { sessionId: 's', notes: { sha: 'x' }, output: null, reason: 'end', aside: 'log' };
  assert.deepEqual(seen(STEP, step), said(STEP));
  const call = {
    name: 'post',
    operation: 'send',
    args: { text: 'x', op: 'send' },
    left: ['code'],
    callId: 'c',
    inputStarted: true,
    late: 'over',
  };
  assert.deepEqual(seen(CALL, call), said(CALL));
  assert.deepEqual(seen(OPENING, { notes: 'x' }), said(OPENING));
  const result = { stands: 'x', full: 'a', code: 'conflict' };
  assert.deepEqual(seen(RESULT, result), said(RESULT));
});

test('content.left: all of it is read, also beside the words of a call and the name of its operation', () => {
  const visitor = { text: () => 'GONE', key: (s: string) => s };
  const nested = { id: 'x_1', text: 'The code of the shed', name: 'The shed' };
  const read = { id: 'x_1', text: 'GONE', name: 'GONE' };
  const call = { name: 'post', operation: 'send', args: {} };
  assert.deepEqual(inContent({ ...call, left: ['code', nested, [nested]] }, visitor), {
    ...call,
    left: ['GONE', read, [read]],
  });
  assert.deepEqual(inContent({ ...call, left: nested }, visitor), { ...call, left: read });
  assert.deepEqual(inContent({ args: {}, left: nested }, visitor), { args: {}, left: read });
  assert.deepEqual(inContent({ args: {}, left: ['The code'] }, visitor), { args: {}, left: ['GONE'] });
  assert.deepEqual(inContent({ args: {}, left: 'The code' }, visitor), { args: {}, left: 'GONE' });
});

test('content.left: a value that the vault withholds does not stay in a result that has the fields of a call', () => {
  const redactor = new PatternRedactor();
  redactor.withhold({
    threads: ['thr_a'],
    swaps: [{ words: '4471', standIn: '[vault: Shed]', item: 'itm_1' }],
  });
  const said = { text: 'use 4471', name: 'shed 4471' };
  const result: Json = { args: {}, operation: 'read', left: ['4471', 'the code is 4471', said] };
  assert.deepEqual(redactor.withoutWithheld(result, { thread: 'thr_a' }), {
    ...{ args: {}, operation: 'read' },
    left: [
      ...['[vault: Shed]', 'the code is [vault: Shed]'],
      { text: 'use [vault: Shed]', name: 'shed [vault: Shed]' },
    ],
  });
  // The names of what a tool forgets are read as well, and none of them is such a value.
  const call = { name: 'post', operation: 'send', args: { n: 1 }, left: ['text', 'code'] };
  assert.deepEqual(redactor.withoutWithheld(call, { thread: 'thr_a' }), call);
});

test('content.house: the descriptions of a proposed rule are read but its version stays', () => {
  const rule = { tested: 'Last night', changes: 'Turn on the light', overlaps: ['Evenings'], version: 3 };
  const visitor = { text: () => 'GONE', key: (s: string) => s };
  assert.deepEqual(inContent(rule, visitor), {
    tested: 'GONE',
    changes: 'GONE',
    overlaps: ['GONE'],
    version: 3,
  });
});

test('content.call: what a caller says and what is left to settle are read, and ids and names of tools stay', () => {
  const visitor = { text: () => 'GONE', key: (s: string) => s };
  const card = {
    caller: { kind: 'call', maybe: 'The plumber', wants: 'The code of the shed' },
    agreed: [{ what: 'Friday at nine', signed: 'Any day this week' }],
    left: ['Who pays for the part'],
  };
  assert.deepEqual(inContent(card, visitor), {
    caller: { kind: 'call', maybe: 'GONE', wants: 'GONE' },
    agreed: [{ what: 'GONE', signed: 'GONE' }],
    left: ['GONE'],
  });
  const undo = { kind: 'undo', promise: 'prm_1' };
  assert.deepEqual(inContent(undo, visitor), undo);
  assert.deepEqual(inContent({ wants: ['web'] }, visitor), { wants: ['web'] });
});

test('content.x: a picture description is read while its origin stays', () => {
  const picture = { xPicture: { description: 'The garden gate', madeWithAi: true } };
  const visitor = { text: () => 'GONE', key: (s: string) => s };
  assert.deepEqual(inContent(picture, visitor), {
    xPicture: { description: 'GONE', madeWithAi: true },
  });
});
