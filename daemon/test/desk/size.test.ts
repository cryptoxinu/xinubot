import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MOST_MEMORY_BYTES, mostMemory, sizeFor } from '../../src/desk/size.ts';

test('size_by_host: from 24 GB on every host gives the same guest, and a smaller one none', () => {
  for (const gb of [8, 16, 23]) assert.equal(sizeFor(gb * 1024), null, `${gb} GB`);
  for (const gb of [24, 32, 48, 64, 128])
    assert.deepEqual(sizeFor(gb * 1024), { memoryMb: 4096, cpus: 2, diskBytes: 100 * 1024 ** 3 }, `${gb} GB`);
  assert.equal(MOST_MEMORY_BYTES, 4.5 * 1024 ** 3);
});

test('size_by_host: 8 GB is there for a host of 32, and one that is smaller gets what it can have', () => {
  const large = { memoryMb: 8192, cpus: 4, diskBytes: 100 * 1024 ** 3 };
  assert.deepEqual([sizeFor(32 * 1024, 8192), sizeFor(48 * 1024, 8192)], [large, large]);
  assert.equal(sizeFor(24 * 1024, 8192)?.memoryMb, 4096);
  assert.equal(sizeFor(16 * 1024, 8192), null);
  assert.equal(mostMemory(large), 8.5 * 1024 ** 3);
});
