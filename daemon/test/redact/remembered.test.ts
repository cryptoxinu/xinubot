import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reading, remembered } from '../../src/redact/remembered.ts';

test('redact.reading: a full cache still checks every new text and drops its contents after an error', () => {
  const checked: string[] = [];
  const ask = remembered((text) => {
    checked.push(text);
    return text.length;
  }, 1);
  assert.throws(
    () =>
      reading(() => {
        assert.equal(ask('note'), 4);
        assert.equal(
          reading(() => ask('note')),
          4,
        );
        assert.equal(ask('other'), 5);
        assert.equal(ask('other'), 5);
        throw new Error('interrupted');
      }),
    /interrupted/,
  );
  assert.equal(
    reading(() => ask('note')),
    4,
  );
  assert.deepEqual(checked, ['note', 'other', 'other', 'note']);
});
