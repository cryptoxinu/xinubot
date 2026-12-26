import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COPIES_MOST, GB, roomFor } from '../../src/desk/room.ts';
import { sizeFor } from '../../src/desk/size.ts';
import type { MacDisk } from '../../src/desk/types.ts';
import { newGuest } from './facts.ts';

const size = sizeFor(48 * 1024) ?? assert.fail('this host has a guest');
const start = (o: Partial<MacDisk> = {}) => roomFor('start', newGuest(o), size);
/** The volume of 64 GB when the disk holds `live` and the copies `held` beyond it. */
const with64 = (live: number, held: number, o: Partial<MacDisk> = {}): Partial<MacDisk> => ({
  liveHeld: live,
  volume: { used: live + held, free: 64 * GB - live - held },
  ...o,
});

test('room.first_start: a new guest starts on its volume of 64 GB, though its copy looks as large as its disk', () => {
  // The disk may still grow by 26.7 GB, and the copies may keep 8.
  assert.deepEqual(start(), { kind: 'fits', growth: size.diskBytes - 27 * GB + COPIES_MOST, beside: 0 });
});

test('room.full_disk: a full disk and full copies still leave the volume 2 GB', () => {
  const full = start(with64(size.diskBytes, COPIES_MOST));
  assert.deepEqual(full, { kind: 'fits', growth: 0, beside: 0 });
  assert.ok(64 * GB - size.diskBytes - COPIES_MOST > 2 * GB);
});

test('room.copies_over: at 8 GB it starts; one byte more, and the copy before the run goes first', () => {
  const both = { copies: ['setup', 'before_run'] as const };
  assert.equal(start(with64(30 * GB, COPIES_MOST, both)).kind, 'fits');
  assert.deepEqual(start(with64(30 * GB, COPIES_MOST + 1, both)), { kind: 'drop', copy: 'before_run' });
  // Without it, and still too much: nothing starts.
  assert.deepEqual(start(with64(30 * GB, COPIES_MOST + 1)), {
    ...{ kind: 'full', where: 'copies', have: COPIES_MOST + 1, need: COPIES_MOST },
  });
});

test('room.start_disk: 110 GB stay free for others after all that the guest may still take', () => {
  const growth = size.diskBytes - 27 * GB + COPIES_MOST;
  const least = 110 * GB + growth;
  assert.equal(start({ startDiskFree: least }).kind, 'fits');
  assert.deepEqual(start({ startDiskFree: least - 1 }), {
    ...{ kind: 'full', where: 'start_disk', have: least - 1, need: least },
  });
  assert.equal(start({ startDiskFree: NaN }).kind, 'full');
});

test('room.data_folder: with no volume of its own nobody knows what the copies hold, so all of it counts as to come', () => {
  const growth = size.diskBytes - 27 * GB + COPIES_MOST;
  assert.deepEqual(start({ volume: null }), { kind: 'fits', growth, beside: 0 });
  assert.equal(start({ volume: null, startDiskFree: 110 * GB + growth - 1 }).kind, 'full');
});

test('room.other_volume: a volume that others filled stops the start by what is free there', () => {
  const full = start({ volume: { used: 27 * GB, free: 30 * GB } });
  assert.ok(full.kind === 'full' && full.where === 'volume' && full.have === 30 * GB);
});

test('room.create: the image of Apple and the guest fit the volume, and what is unpacked the start disk beside it', () => {
  const empty = { liveHeld: 0, copies: [] };
  const create = (startDiskFree: number, free = 64 * GB) =>
    roomFor('create', newGuest({ ...empty, startDiskFree, volume: { used: 0, free } }), size);
  assert.deepEqual(create(173 * GB), { kind: 'fits', growth: 54 * GB, beside: 9 * GB });
  assert.deepEqual(create(173 * GB - 1), {
    ...{ kind: 'full', where: 'start_disk', have: 173 * GB - 1, need: 173 * GB },
  });
  // The volume need not hold what is unpacked elsewhere.
  assert.equal(create(173 * GB, 54 * GB).kind, 'fits');
  assert.deepEqual(create(200 * GB, 54 * GB - 1), {
    ...{ kind: 'full', where: 'volume', have: 54 * GB - 1, need: 54 * GB },
  });
});
