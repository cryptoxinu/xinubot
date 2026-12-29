import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '../../gen/ts/index.ts';
import { DecodeError, decode } from '../../src/decode.ts';
import { validatorOf } from '../helpers.ts';

const ULID = '01JZ0000000000000000000000';
const request = (more: JsonObject): JsonObject => ({ clientOpId: 'op-1', ...more });

test('a wiki page is started by a name, or changed by its id', () => {
  const validate = validatorOf('WikiPageRequest');
  const pageId = `wkp_${ULID}`;
  const good: JsonObject[] = [
    { name: 'Boathouse' },
    { pageId, kind: 'company' },
    { pageId, title: 'Acme' },
    { pageId, alias: 'Acme Ltd' },
    { pageId, domain: 'acme.example' },
  ];
  for (const g of good) {
    assert.ok(validate(request(g)), JSON.stringify(g));
    assert.equal(validate(g), false, 'without the id of the operation');
  }
  const bad: JsonObject[] = [
    {},
    { title: 'Acme' },
    { name: 'Boathouse', pageId },
    { name: 'x'.repeat(121) },
    { pageId: 'wkp_1' },
    { pageId, kind: 'trip' },
    { pageId, domain: 'x'.repeat(254) },
    { pageId, domains: ['acme.example'] },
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
