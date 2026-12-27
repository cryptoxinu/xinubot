import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { COPIES_MOST, GB, VOLUME_LEAST, roomFor } from '../../src/desk/room.ts';
import { sizeFor } from '../../src/desk/size.ts';
import type { MacDisk } from '../../src/desk/types.ts';
import { VOLUME, newGuest } from './facts.ts';

const size = sizeFor(48 * 1024) ?? assert.fail('this host has a guest');
const start = (o: Partial<MacDisk> = {}) => roomFor('start', newGuest(o), size);
/** The volume when the disk holds `live` and the copies `held` beyond it. */
const onVolume = (live: number, held: number, o: Partial<MacDisk> = {}): Partial<MacDisk> => ({
  liveHeld: live,
  volume: { used: live + held, free: VOLUME - live - held },
  ...o,
});

test('room.first_start: a new guest starts on its volume, though its copy looks as large as its disk', () => {
  // The disk may still grow by 80.4 GB, and the copies may keep 8.
  assert.deepEqual(start(), {
    kind: 'fits',
    growth: size.diskBytes - 27 * GB + COPIES_MOST,
    kept: 0,
    beside: 0,
  });
});

test('room.full_disk: a full disk and full copies still leave the volume 2 GB', () => {
  const full = start(onVolume(size.diskBytes, COPIES_MOST));
  assert.deepEqual(full, { kind: 'fits', growth: 0, kept: 0, beside: 0 });
  assert.ok(VOLUME - size.diskBytes - COPIES_MOST > 2 * GB);
});

test('room.copies_over: at 8 GB it starts; one byte more, and the copy before the run goes first', () => {
  const both = { copies: ['setup', 'before_run'] as const };
  assert.equal(start(onVolume(30 * GB, COPIES_MOST, both)).kind, 'fits');
  assert.deepEqual(start(onVolume(30 * GB, COPIES_MOST + 1, both)), { kind: 'drop', copy: 'before_run' });
  // Without it, and still too much: nothing starts.
  assert.deepEqual(start(onVolume(30 * GB, COPIES_MOST + 1)), {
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

test('room.one_size: the disk that Xinu Host makes is the one that is reckoned with, and the volume of the setup holds it', () => {
  const read = (path: string, number: RegExp): number => {
    const found = number.exec(readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8'))?.[1];
    return Number(found?.replaceAll('_', '') ?? assert.fail(`${path} has no such number any more`));
  };
  const maker = 'apps/mac/Packages/OwnMac/Sources/OwnMac/FrameworkTools.swift';
  assert.equal(read(maker, /static let diskBytes = ([\d_]+)/), size.diskBytes);
  const volume = read('scripts/home-setup.sh', /^MAC_GB=(\d+)$/m) * GB;
  assert.ok(volume >= size.diskBytes + COPIES_MOST + VOLUME_LEAST);
});

test('room.reserved: what macOS keeps for the volume is not asked of the start disk once more', () => {
  const growth = size.diskBytes - 27 * GB + COPIES_MOST;
  const volume = { used: 27 * GB, free: VOLUME - 27 * GB, reserved: VOLUME };
  // What is free on the start disk is without the reserve already, so 110 GB there are enough.
  assert.deepEqual(start({ volume, startDiskFree: 110 * GB }), {
    kind: 'fits',
    growth,
    kept: growth,
    beside: 0,
  });
  const short = start({ volume, startDiskFree: 110 * GB - 1 });
  assert.ok(short.kind === 'full' && short.where === 'start_disk' && short.need === 110 * GB);
  // Of a smaller reserve only what is not used yet.
  const part = start({ volume: { ...volume, reserved: 30 * GB }, startDiskFree: 110 * GB + growth - 3 * GB });
  assert.deepEqual(part, { kind: 'fits', growth, kept: 3 * GB, beside: 0 });
  // One that is used up keeps nothing more, and gives nothing back.
  const used = start({ volume: { ...volume, reserved: 20 * GB }, startDiskFree: 110 * GB + growth - 1 });
  assert.equal(used.kind, 'full');
});

test('room.reserved: right after a setup with just enough room the Mac can be made', () => {
  // 270 GB were free. 20 are kept for the data and 130 for the Mac.
  const disk = newGuest({
    ...{ liveHeld: 0, copies: [], startDiskFree: (270 - 20 - 130) * GB },
    volume: { used: 0, free: VOLUME, reserved: VOLUME },
  });
  assert.deepEqual(roomFor('create', disk, size), {
    ...{ kind: 'fits', growth: 54 * GB, kept: 54 * GB, beside: 9 * GB },
  });
});

test('room.data_folder: with no volume of its own nobody knows what the copies hold, so all of it counts as to come', () => {
  const growth = size.diskBytes - 27 * GB + COPIES_MOST;
  assert.deepEqual(start({ volume: null }), { kind: 'fits', growth, kept: 0, beside: 0 });
  assert.equal(start({ volume: null, startDiskFree: 110 * GB + growth - 1 }).kind, 'full');
});

test('room.other_volume: a volume that others filled stops the start by what is free there', () => {
  const full = start({ volume: { used: 27 * GB, free: 30 * GB } });
  assert.ok(full.kind === 'full' && full.where === 'volume' && full.have === 30 * GB);
});

test('room.create: the image of Apple and the guest fit the volume, and what is unpacked the start disk beside it', () => {
  const empty = { liveHeld: 0, copies: [] };
  const create = (startDiskFree: number, free = VOLUME) =>
    roomFor('create', newGuest({ ...empty, startDiskFree, volume: { used: 0, free } }), size);
  assert.deepEqual(create(173 * GB), { kind: 'fits', growth: 54 * GB, kept: 0, beside: 9 * GB });
  assert.deepEqual(create(173 * GB - 1), {
    ...{ kind: 'full', where: 'start_disk', have: 173 * GB - 1, need: 173 * GB },
  });
  // The volume need not hold what is unpacked elsewhere.
  assert.equal(create(173 * GB, 54 * GB).kind, 'fits');
  assert.deepEqual(create(200 * GB, 54 * GB - 1), {
    ...{ kind: 'full', where: 'volume', have: 54 * GB - 1, need: 54 * GB },
  });
});
