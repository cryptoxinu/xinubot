import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '../../gen/ts/index.ts';
import { DecodeError, decode } from '../../src/decode.ts';
import { validatorOf } from '../helpers.ts';

const ULID = '01JZ0000000000000000000000';
const request = (more: JsonObject): JsonObject => ({ clientOpId: 'op-1', ...more });

test('a wiki page is asked for by its kind, with the fields of that kind', () => {
  const validate = validatorOf('WikiPageRequest');
  const list = (length: number): string[] => Array.from({ length }, (_, i) => `name ${i}`);
  const good: JsonObject[] = [
    { kind: 'person', entityId: `ent_${ULID}` },
    { kind: 'company', title: 'Acme', domains: ['acme.example'] },
    { kind: 'project', title: 'Boathouse' },
    { kind: 'trip', title: 'Lisbon', aliases: list(5) },
  ];
  for (const g of good) {
    assert.ok(validate(request(g)), JSON.stringify(g));
    assert.equal(validate(g), false, 'without the id of the operation');
  }
  const bad: JsonObject[] = [
    {},
    { kind: 'person' },
    { kind: 'person', title: 'Somebody' },
    { kind: 'person', entityId: `ent_${ULID}`, title: 'Somebody' },
    { kind: 'company' },
    { kind: 'company', title: 'Acme' },
    { kind: 'company', domains: ['acme.example'] },
    { kind: 'project' },
    { kind: 'project', title: 'Boathouse', aliases: list(6) },
    { kind: 'trip', aliases: list(1) },
    { kind: 'trip', title: 'Lisbon', aliases: list(6) },
    { kind: 'planet', title: 'Mars' },
  ];
  for (const b of bad) assert.equal(validate(request(b)), false, JSON.stringify(b));
});

test('a wiki source is exactly one of a file, an address and a source', () => {
  const validate = validatorOf('WikiSourceRequest');
  const each: JsonObject[] = [
    { blob: '0'.repeat(64) },
    { url: 'https://example.com/a' },
    { source: `wks_${ULID}` },
  ];
  for (const one of each) {
    assert.ok(validate(request(one)));
    assert.ok(validate(request({ ...one, pages: [`wkp_${ULID}`] })));
    assert.deepEqual(decode('WikiSourceRequest', request(one)), request(one));
  }
  for (const wrong of [{}, { ...each[0], ...each[1] }, { ...each[0], ...each[1], ...each[2] }]) {
    assert.equal(validate(request(wrong)), false, JSON.stringify(wrong));
    assert.throws(() => decode('WikiSourceRequest', request(wrong)), DecodeError);
  }
});

test('the body of a hook has a greatest size', () => {
  const validate = validatorOf('HookRequest');
  assert.ok(validate(null));
  assert.ok(validate({ text: 'x'.repeat(999_994) }));
  assert.equal(validate({ text: 'x'.repeat(999_995) }), false);
  assert.deepEqual(validate.faults, [{ path: '', rule: 'maxSize' }]);
});
