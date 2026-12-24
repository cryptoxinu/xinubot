import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '../../gen/ts/index.ts';
import type { ReceivedTypes } from '../../gen/ts/received.ts';
import * as validators from '../../gen/ts/validators.ts';
import { DecodeError, decode } from '../../src/decode.ts';
import { type Fixture, fixtures, readJson, validatorOf } from '../helpers.ts';

const read = (type: string, value: Json): unknown => decode(type as keyof ReceivedTypes, value);
const isObject = (v: Json): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

test('codegen.round_trip: every type has a fixture', () => {
  const types = new Set(fixtures.map((f) => `validate${f.type}`));
  assert.deepEqual(
    Object.keys(validators).filter((name) => name !== 'helperMethods' && !types.has(name)),
    [],
  );
});

test('codegen.round_trip: every fixture is valid and comes back unchanged', () => {
  for (const { type, value } of fixtures) {
    const validate = validatorOf(type);
    assert.ok(validate(value), `${type} ${JSON.stringify(validate.faults)}`);
    assert.deepEqual(read(type, value), value, type);
  }
});

test('codegen.round_trip: a field that is missing or not known is refused by the validator', () => {
  let objects = 0;
  for (const { type, value } of fixtures) {
    if (!isObject(value) || ['JsonObject', 'HookRequest'].includes(type)) continue;
    objects++;
    assert.equal(validatorOf(type)({ ...value, notAField: 1 }), false, type);
  }
  assert.ok(objects > 400);
  assert.equal(validatorOf('ThreadModelRequest')({}), false);
});

test('codegen.round_trip: what a newer daemon sends becomes unknown', () => {
  const unknown = readJson('proto/fixtures/unknown.json') as (Fixture & { name: string; decoded: Json })[];
  for (const { name, type, value, decoded } of unknown) {
    assert.equal(validatorOf(type)(value), false, name);
    assert.deepEqual(read(type, value), decoded, name);
  }
});

test('codegen.round_trip: a new field is left out, but never in a signed body', () => {
  const block = { type: 'text', text: 'hello' };
  assert.deepEqual(read('TextBlock', { ...block, colour: 'red' }), block);
  const approval = fixtures.find((f) => f.type === 'ApprovalBody')?.value;
  assert.ok(approval !== undefined && isObject(approval));
  assert.throws(() => read('ApprovalBody', { ...approval, colour: 'red' }), DecodeError);
  assert.throws(() => read('ApprovalBody', { ...approval, decision: 'maybe' }), DecodeError);
  assert.throws(() => read('Subject', { kind: 'planet' }), DecodeError);
});
