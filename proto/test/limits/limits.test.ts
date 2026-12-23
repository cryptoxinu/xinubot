import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '../../gen/ts/index.ts';
import { DecodeError, decode } from '../../src/decode.ts';
import { MAX_DEPTH, MAX_VALUES } from '../../src/validator.ts';
import { validatorOf } from '../helpers.ts';

function nested(levels: number): Json {
  let value: Json = 0;
  for (let i = 0; i < levels; i++) value = { a: value };
  return value;
}

test('a value is refused past the greatest depth, however deep it is', () => {
  const validate = validatorOf('JsonObject');
  assert.equal(validate(nested(MAX_DEPTH)), true);
  for (const levels of [MAX_DEPTH + 1, 200_000]) {
    assert.equal(validate(nested(levels)), false);
    assert.deepEqual(validate.faults, [{ path: '', rule: 'depth' }]);
    assert.throws(() => decode('JsonObject', nested(levels)), DecodeError);
  }
});

test('a value is refused past the greatest size', () => {
  const validate = validatorOf('JsonObject');
  const list = (length: number): Json => ({ list: new Array<Json>(length).fill(0) });
  assert.equal(validate(list(MAX_VALUES - 2)), true);
  assert.equal(validate(list(MAX_VALUES)), false);
  assert.deepEqual(validate.faults, [{ path: '', rule: 'size' }]);
  assert.throws(() => decode('JsonObject', list(MAX_VALUES)), DecodeError);
});

test('a fault names the place and the rule, never the value', () => {
  const validate = validatorOf('TextBlock');
  assert.equal(validate({ type: 'text', text: 5 }), false);
  assert.deepEqual(validate.faults, [{ path: '/text', rule: 'type' }]);
});
