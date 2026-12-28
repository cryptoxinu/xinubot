import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { MOST_MEMORY_BYTES } from '../../src/desk/size.ts';
import { MACHINE_DISK_FLOOR, MACHINE_DISK_SPARE } from '../../src/engine/big-pieces.ts';
import { RoomLooks } from '../../src/engine/room-looks.ts';
import { MemorySigns } from '../../src/engine/memory-signs.ts';
import type { HostMemory, MemoryLevel, Piece } from '../../src/engine/types.ts';
import { type EngineTest, GB, engineStart, queueRun, rest } from '../support/engine-start.ts';
import { codeIs } from '../support/temp-store.ts';

const MB = 1024 ** 2;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const memory = (freeGb: number, o: Partial<HostMemory> = {}): HostMemory => ({
  ...{ freeBytes: freeGb * GB, pressure: 1, swappedOutBytes: 9 * GB },
  ...o,
});

void test('memory.signs: free memory counts after a minute, swap by its growth, and calm only after ten', () => {
  type Step = [minute: number, m: HostMemory, level: MemoryLevel];
  const out = (mb: number): number => 9 * GB + mb * MB;
  const cases: Record<string, Step[]> = {
    'a short dip is nothing': [
      [0, memory(12), 'calm'],
      [1, memory(4), 'calm'],
      [1.5, memory(12), 'calm'],
      [2, memory(4), 'calm'],
      [2.9, memory(4), 'calm'],
    ],
    'low, then very low, and back': [
      [0, memory(6.9), 'calm'],
      [1, memory(6.9), 'tight'],
      [2, memory(4.9), 'tight'],
      [3, memory(4.9), 'short'],
      // It gets no better by halves, and it waits until all is well.
      [4, memory(6), 'short'],
      [13.9, memory(12), 'short'],
      [14, memory(12), 'calm'],
    ],
    'what was in the swap before says nothing': [
      [0, memory(12), 'calm'],
      [5, memory(12, { swappedOutBytes: out(199) }), 'calm'],
      [16, memory(12, { swappedOutBytes: out(398) }), 'calm'],
    ],
    'growth of the swap': [
      [0, memory(12), 'calm'],
      [5, memory(12, { swappedOutBytes: out(200) }), 'tight'],
      [9, memory(12, { swappedOutBytes: out(1024) }), 'short'],
    ],
    'the sign of the system at once': [
      [0, memory(12, { pressure: 2 }), 'short'],
      [9, memory(12), 'short'],
      [10, memory(12), 'calm'],
    ],
  };
  for (const [name, steps] of Object.entries(cases)) {
    const signs = new MemorySigns();
    for (const [minute, m, level] of steps)
      assert.equal(signs.level(minute * MINUTE, m), level, `${name}, minute ${minute}`);
  }
});

interface Lab extends EngineTest {
  gone: string[];
}
async function lab(t: TestContext, freeGb: number): Promise<Lab> {
  const gone: string[] = [];
  const x = await engineStart(t, {
    wire: (h) =>
      h.extend('bigPieces', (p) => {
        for (const piece of ['embedder', 'reader', 'browser', 'machine', 'try'] satisfies Piece[])
          p.onShort(piece, (level) => {
            gone.push(`${piece} ${level}`);
            if (piece === 'browser') throw new Error('it does not close');
          });
      }),
  });
  x.host = { loadPerCore: 0, freeDiskBytes: 200 * GB, memory: memory(freeGb) };
  return Object.assign(x, { gone });
}

void test('memory.room: a large part starts only when the host has room for it and for the others', async (t) => {
  const x = await lab(t, 16);
  const { pieces } = x.e;
  const machine = { memoryBytes: MOST_MEMORY_BYTES, diskBytes: 40 * GB };
  const refused = (piece: Piece, need = machine, code: 'host_busy' | 'disk_low' = 'host_busy') =>
    assert.rejects(pieces.take(piece, need), codeIs(code));

  const ended = await pieces.take('machine', machine);
  // 16 GB are free as the machine has not taken its 4.5 yet: 11.5 are left, and beside a browser 7 stay free.
  await refused('browser', { ...machine, memoryBytes: 4.6 * GB });
  const browser = await pieces.take('browser', { memoryBytes: 2 * GB });
  // One of the two largest at a time, however much is free.
  x.host.memory = memory(60);
  await refused('reader');
  ended();
  const reader = await pieces.take('reader', machine);
  reader();
  browser();

  // After two minutes the free memory itself shows what a part holds.
  x.host.memory = memory(16);
  const settled = await pieces.take('browser', { memoryBytes: 6 * GB });
  await x.clock.advance(2 * MINUTE);
  // The 4.5 GB that E11 measured and the 8 beside them.
  x.host.memory = memory(12.5);
  const second = await pieces.take('machine', machine);
  second();
  settled();

  x.host.memory = memory(12.4);
  await refused('machine');
  x.host.memory = memory(40, { pressure: 2 });
  await refused('embedder', { ...machine, memoryBytes: 1 });
});

void test('disk.machine: what a machine may still write is counted for others and for the volume of the data', async (t) => {
  const x = await lab(t, 40);
  const needed = MACHINE_DISK_FLOOR + MACHINE_DISK_SPARE + 40 * GB;
  const cases: [name: string, inside: number, outside: number | null, fits: boolean][] = [
    ['one disk with room', needed, null, true],
    ['one disk, a byte short', needed - 1, null, false],
    // The volume of the data has a limit of its own, so it never shows 100 GB.
    ['a volume with a limit', 46 * GB, needed, true],
    ['the volume is too small', 46 * GB - 1, needed, false],
    ['others need the disk', 60 * GB, needed - 1, false],
  ];
  for (const [name, freeDiskBytes, freeOutsideBytes, fits] of cases) {
    x.host = { loadPerCore: 0, memory: memory(40), freeDiskBytes };
    if (freeOutsideBytes !== null) x.host.freeOutsideBytes = freeOutsideBytes;
    const asked = x.e.pieces.take('machine', { memoryBytes: MOST_MEMORY_BYTES, diskBytes: 40 * GB });
    if (fits) (await asked)();
    else await assert.rejects(asked, codeIs('disk_low'), name);
  }
});

void test('disk.machine: a machine on a volume of its own takes nothing from the data', async (t) => {
  const x = await lab(t, 40);
  const growth = 40 * GB;
  const outside = growth + 110e9;
  const ask = (freeOutsideBytes: number, volumeFreeBytes: number) => {
    // The volume of the data is nearly full, and that is no matter here.
    x.host = { loadPerCore: 0, memory: memory(40), freeDiskBytes: 6 * GB, freeOutsideBytes };
    return x.e.pieces.take('machine', { memoryBytes: MOST_MEMORY_BYTES, diskBytes: growth, volumeFreeBytes });
  };
  (await ask(outside, growth))();
  await assert.rejects(ask(outside, growth - 1), codeIs('disk_low'));
  await assert.rejects(ask(outside - 1, growth), codeIs('disk_low'));
});

void test('disk.machine: what is unpacked beside a new machine is taken from the start disk, and not from its volume', async (t) => {
  const x = await lab(t, 40);
  const [growth, beside] = [54e9, 9e9];
  const all = growth + beside + MACHINE_DISK_FLOOR + MACHINE_DISK_SPARE;
  const ask = (freeOutsideBytes: number, volumeFreeBytes?: number) => {
    x.host = { loadPerCore: 0, memory: memory(40), freeDiskBytes: freeOutsideBytes, freeOutsideBytes };
    return x.e.pieces.take('machine', {
      ...{ memoryBytes: MOST_MEMORY_BYTES, diskBytes: growth, besideBytes: beside },
      ...(volumeFreeBytes === undefined ? {} : { volumeFreeBytes }),
    });
  };
  (await ask(all, growth))();
  await assert.rejects(ask(all, growth - 1), codeIs('disk_low'));
  await assert.rejects(ask(all - 1, growth), codeIs('disk_low'));
  // The same without a volume of its own.
  (await ask(all))();
  await assert.rejects(ask(all - 1), codeIs('disk_low'));
});

void test('disk.machine: what its volume keeps for it already is not taken from the start disk once more', async (t) => {
  const x = await lab(t, 40);
  const [growth, kept] = [54e9, 50e9];
  const all = growth - kept + MACHINE_DISK_FLOOR + MACHINE_DISK_SPARE;
  const ask = (freeOutsideBytes: number, volumeFreeBytes: number) => {
    x.host = { loadPerCore: 0, memory: memory(40), freeDiskBytes: 6 * GB, freeOutsideBytes };
    return x.e.pieces.take('machine', {
      ...{ memoryBytes: MOST_MEMORY_BYTES, diskBytes: growth, keptBytes: kept, volumeFreeBytes },
    });
  };
  (await ask(all, growth))();
  await assert.rejects(ask(all - 1, growth), codeIs('disk_low'));
  await assert.rejects(ask(all, growth - 1), codeIs('disk_low'));
});

void test('disk.machine: a machine that runs goes once when others need the disk, and nothing else does', async (t) => {
  const x = await lab(t, 40);
  x.host = { ...x.host, freeDiskBytes: 60 * GB, freeOutsideBytes: 130 * GB };
  const release = await x.e.pieces.take('machine', { memoryBytes: MOST_MEMORY_BYTES });
  (await x.e.pieces.take('browser', { memoryBytes: GB }))();
  x.host.freeOutsideBytes = MACHINE_DISK_FLOOR;
  await x.clock.advance(MINUTE);
  assert.deepEqual(x.gone, []);
  x.host.freeOutsideBytes = MACHINE_DISK_FLOOR - 1;
  await x.clock.advance(MINUTE);
  assert.deepEqual([x.gone, x.e.pieces.level], [['machine disk'], 'calm']);
  release();
  // With none up there is nobody to tell.
  await x.clock.advance(5 * MINUTE);
  assert.equal(x.gone.length, 1);
});

void test('disk.machine: 110 and 100 GB are decimal, as macOS and the setup count them (R-560)', async (t) => {
  const x = await lab(t, 40);
  const growth = 27e9;
  x.host = { ...x.host, freeDiskBytes: 40e9, freeOutsideBytes: growth + 110e9 };
  const release = await x.e.pieces.take('machine', { memoryBytes: MOST_MEMORY_BYTES, diskBytes: growth });
  for (const [free, gone] of [
    [106e9, []],
    [100e9, []],
    [99.9e9, ['machine disk']],
  ] as const) {
    x.host.freeOutsideBytes = free;
    await x.clock.advance(MINUTE);
    assert.deepEqual(x.gone, gone, String(free));
  }
  release();
});

void test('memory.room: two that ask at once do not count on the same memory', async (t) => {
  const x = await lab(t, 16);
  const asked = await Promise.allSettled(
    [1, 2].map(() => x.e.pieces.take('browser', { memoryBytes: 5 * GB })),
  );
  assert.deepEqual(asked.map((a) => a.status).sort(), ['fulfilled', 'rejected']);
});

void test('memory.kept: a reservation survives settling and a restart samples capacity again', async (t) => {
  const x = await lab(t, 16);
  const { pieces } = x.e;
  const need = { memoryBytes: MOST_MEMORY_BYTES, isKept: true };
  const release = await pieces.take('machine', need);
  await x.clock.advance(3 * MINUTE);
  await assert.rejects(pieces.take('reader', { memoryBytes: 4 * GB }), codeIs('host_busy'));
  await pieces.recheckMachine(need);
  x.host.memory = memory(12);
  await assert.rejects(pieces.recheckMachine(need), codeIs('host_busy'));
  release();
  (await pieces.take('reader', { memoryBytes: 4 * GB }))();
});

void test('memory.short: recovery delay is not continuous severe pressure', () => {
  const signs = new MemorySigns();
  signs.level(0, memory(12, { pressure: 2 }));
  signs.level(MINUTE, memory(12, { pressure: 2 }));
  assert.equal(signs.severeMs, MINUTE);
  assert.equal(signs.level(2 * MINUTE, memory(12)), 'short');
  assert.equal(signs.severeMs, 0);
  signs.level(3 * MINUTE, memory(12, { pressure: 2 }));
  assert.equal(signs.severeMs, 0);
});

void test('memory.kept: a machine that is there for good and a reader stand beside each other, each with room of its own', async (t) => {
  const x = await lab(t, 30);
  const { pieces } = x.e;
  const machine = { memoryBytes: MOST_MEMORY_BYTES, isKept: true };
  const ended = await pieces.take('machine', machine);
  await assert.rejects(pieces.take('machine', machine), codeIs('host_busy'));
  // 25.5 GB are left, and 8 stay free beside the reader.
  await assert.rejects(pieces.take('reader', { memoryBytes: 17.6 * GB }), codeIs('host_busy'));
  const read = await pieces.take('reader', { memoryBytes: 17 * GB });
  ended();
  x.host.memory = memory(30);
  await x.clock.advance(3 * MINUTE);
  (await pieces.take('machine', machine))();
  await assert.rejects(pieces.take('machine', { memoryBytes: MOST_MEMORY_BYTES }), codeIs('host_busy'));
  read();
});

void test('setup.proposes_ready: what fits in 95 looks of 100 of a whole hour, and what the machine holds counts as free', async (t) => {
  const looks = new RoomLooks();
  for (let i = 0; i < 100; i++) looks.saw(i * 36_000, i % 20 === 0 ? null : 12 * GB);
  const at = 99 * 36_000;
  assert.equal(looks.hadFree(at, 12 * GB), true);
  assert.equal(looks.hadFree(at, 12 * GB + 1), false);
  const less = new RoomLooks();
  for (let i = 0; i < 100; i++) less.saw(i * 36_000, i < 6 ? GB : 12 * GB);
  assert.equal(less.hadFree(at, 12 * GB), false);
  // The hour goes on, and what was before it is forgotten.
  less.saw(100 * 36_000, 12 * GB);
  assert.equal(less.hadFree(100 * 36_000, 12 * GB), true);
  const young = new RoomLooks();
  for (let i = 0; i < 100; i++) young.saw(i * 10_000, 30 * GB);
  assert.equal(young.hadFree(1_000_000, GB), false, 'a quarter of an hour says nothing');

  // 4.5 GB and 7 beside it are 11.5.
  const x = await lab(t, 11.5);
  await x.clock.advance(60 * MINUTE);
  assert.deepEqual([x.e.pieces.fitsForGood(4.5 * GB), x.e.pieces.fitsForGood(8.5 * GB)], [true, false]);
  x.host.memory = memory(12.5);
  await x.clock.advance(MINUTE);
  await x.e.pieces.take('machine', { memoryBytes: 4.5 * GB, isKept: true });
  x.host.memory = memory(8);
  await x.clock.advance(61 * MINUTE);
  assert.deepEqual([x.e.pieces.fitsForGood(4.5 * GB), x.e.pieces.fitsForGood(8.5 * GB)], [true, false]);
});

void test('memory.unknown: without an answer about memory nothing large starts, and the small ones do', async (t) => {
  const x = await lab(t, 16);
  delete x.host.memory;
  for (const piece of ['machine', 'reader'] as const)
    await assert.rejects(x.e.pieces.take(piece, { memoryBytes: 1 }), codeIs('host_busy'));
  (await x.e.pieces.take('browser', { memoryBytes: GB }))();
  x.sample = () => Promise.reject(new Error('nobody answers'));
  await assert.rejects(x.e.pieces.take('machine', { memoryBytes: 1 }), codeIs('host_busy'));
});

void test('memory.give_up: the parts go in their order, the owner is answered, and the rest waits', async (t) => {
  const x = await lab(t, 16);
  const release = await x.e.pieces.take('machine', { memoryBytes: GB });
  x.host.memory = memory(6.5);
  // With a large part up the host is asked every ten seconds, so that it is known in little more than a minute.
  await x.clock.advance(MINUTE + 20_000);
  assert.deepEqual([x.e.pieces.level, x.gone], ['tight', ['try tight', 'machine tight']]);
  release();

  const background = queueRun(x, { thread: x.thread(), source: 'webhook' });
  const owner = x.say(x.thread(), 'What is on today?');
  await rest();
  assert.deepEqual([x.run(owner).state, x.run(background).state], ['succeeded', 'queued']);

  x.host.memory = memory(4);
  await x.clock.advance(3 * MINUTE);
  // One that fails to close holds up no other.
  assert.deepEqual(x.gone.slice(2), ['machine short', 'browser short', 'reader short', 'embedder short']);
  const asked = x.say(x.thread(), 'And tomorrow?');
  await rest();
  assert.equal(x.run(asked).state, 'succeeded');

  x.host.memory = memory(16);
  await x.clock.advance(12 * MINUTE);
  assert.equal(x.run(background).state, 'succeeded');
  assert.equal(x.gone.length, 6);
  assert.deepEqual(
    x.events('health.changed').map((e) => [e['component'], e['state']]),
    [
      ['host_memory', 'degraded'],
      ['host_memory', 'ok'],
    ],
  );
});

void test('memory.notice: three short days in a week are said once', async (t) => {
  const x = await lab(t, 16);
  x.thread();
  const notices = (): unknown[] =>
    x
      .cards('notice')
      .map((c) => c.body['code'])
      .filter((code) => code === 'memory_short');
  const shortDay = async (): Promise<void> => {
    x.host.memory = memory(16, { pressure: 4 });
    await x.clock.advance(2 * MINUTE);
    x.host.memory = memory(16);
    await x.clock.advance(12 * MINUTE);
  };
  await shortDay();
  await shortDay();
  await x.clock.jump(DAY);
  await shortDay();
  assert.deepEqual(notices(), []);
  // The days outlive a restart.
  await x.crash();
  await x.clock.jump(DAY);
  await shortDay();
  await shortDay();
  assert.deepEqual(notices(), ['memory_short']);
});
