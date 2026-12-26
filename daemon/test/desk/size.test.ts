import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MOST_MEMORY_BYTES, sizeFor } from '../../src/desk/size.ts';

test('size_by_host: from 24 GB on every host gives the same guest, and a smaller one none', () => {
  for (const gb of [8, 16, 23]) assert.equal(sizeFor(gb * 1024), null, `${gb} GB`);
  for (const gb of [24, 32, 48, 64, 128])
    assert.deepEqual(sizeFor(gb * 1024), { memoryMb: 4096, cpus: 2, diskBytes: 50 * 1024 ** 3 }, `${gb} GB`);
  assert.equal(MOST_MEMORY_BYTES, 4.5 * 1024 ** 3);
});
