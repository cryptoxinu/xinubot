import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTOCOL_VERSION } from '../../src/index.ts';

test('proto.smoke: the protocol has a version', () => {
  assert.equal(PROTOCOL_VERSION, 0);
});
