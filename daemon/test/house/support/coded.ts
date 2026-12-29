import type { JsonObject } from '@xinu/proto';
import type { CodeRunner } from '../../../src/house/describe/code.ts';

/**
 * As a bot writes it for a maker whose list says only what there is: how each thing is stands at an address of its own,
 * and a brightness is counted to 254.
 */
export const DRIVE = `import { readFileSync, writeFileSync } from 'node:fs';
import { next } from './next.mjs';
const input = JSON.parse(readFileSync('in/input.json', 'utf8'));
writeFileSync('out/result.json', JSON.stringify({ v: 1, ...next(input) }));
`;
export const NEXT = `const share = (n) => Math.max(1, Math.round((n / 254) * 100));
const get = (path) => ({ ask: { method: 'GET', path } });
export function next({ op, ref, ability, value, said }) {
  if (op === 'act') {
    const json = ability === 'level' ? { bri: Math.round((value / 100) * 254) } : { on: value === 'on' };
    if (said.length === 0) return { ask: { method: 'PUT', path: '/v1/things/' + ref, json } };
    if (said[0].status !== 200) return { result: 'refused' };
    if (said.length === 1) return get('/v1/now?thing=' + ref);
    const { on, bri } = said[1].body;
    const isSo = ability === 'level' ? share(bri) === value : on === (value === 'on');
    return isSo ? { result: 'confirmed', also: { power: on ? 'on' : 'off' } } : { result: 'sent' };
  }
  if (said.length === 0) return get('/v1/things');
  const { things } = said[0].body;
  if (said.length <= things.length) return get('/v1/now?thing=' + things[said.length - 1].id);
  return {
    things: things.map(({ id, name }, i) => {
      const { on, bri } = said[i + 1].body;
      const states = { power: on ? 'on' : 'off', level: share(bri) };
      return { ref: id, name, abilities: ['power', 'level'], states };
    }),
  };
}
`;
export const TESTED = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { next } from '../src/next.mjs';
test('it reads the list first', () => {
  assert.deepEqual(next({ op: 'list', said: [] }), { ask: { method: 'GET', path: '/v1/things' } });
});
`;
export const CODE: JsonObject = {
  reads: ['/v1/things', '/v1/now?thing={thing}'],
  asks: [{ method: 'PUT', path: '/v1/things/{thing}' }],
  sets: ['power', 'level'],
  files: { 'src/drive.mjs': DRIVE, 'src/next.mjs': NEXT, 'tests/next.test.mjs': TESTED },
};
export const HALDEN_BY_CODE: JsonObject = {
  ...{ v: 1, slug: 'own_halden', name: 'Halden', origin: 'https://api.example.com' },
  key: {
    ...{ label: 'Halden key', removeBy: 'delete it in the Halden app.' },
    ...{ header: 'X-Halden-Key', value: '{key}' },
  },
  things: { kind: 'light' },
  code: CODE,
};
export const codeBut = (more: JsonObject): JsonObject => ({
  ...HALDEN_BY_CODE,
  code: { ...CODE, ...more },
});

/** Stands for the sandbox: `program` is what the code would write for an input. */
export const runs = (program: (input: JsonObject) => unknown): CodeRunner => ({
  run: ({ input }) => Promise.resolve(JSON.stringify(program(input as JsonObject))),
  tests: () => Promise.resolve(1),
});
