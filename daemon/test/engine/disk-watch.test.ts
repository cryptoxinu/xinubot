import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DiskWatch } from '../../src/engine/disk-watch.ts';
import type { HostSample } from '../../src/engine/types.ts';
import { engineStart, rest } from '../support/engine-start.ts';
import { fakeModule } from '../support/fake-start.ts';

const GB = 1e9;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const of = (free: number, size: number, own?: number): HostSample =>
  own === undefined
    ? { loadPerCore: 0, freeDiskBytes: free * GB, diskBytes: size * GB }
    : { loadPerCore: 0, freeDiskBytes: own * GB, freeOutsideBytes: free * GB, diskBytes: size * GB };

/** What it says after so many hours, each with what is free then. */
function after(hours: number, free: (hour: number) => number, size = 2000): string | null {
  const w = new DiskWatch();
  for (let h = 0; h <= hours; h++) w.saw(of(free(h), size), h * HOUR);
  return w.says;
}

test('disk.fills: the share that is left', () => {
  const cases: [string, number, number, boolean][] = [
    ['a tenth of a usual disk', 49, 500, true],
    ['a little more than that', 51, 500, false],
    ['a very large disk, of which a tenth is plenty', 210, 8000, false],
    ['and one that has little all the same', 190, 8000, true],
    ['a small disk, long before 5 GB', 10, 60, true],
  ];
  for (const [name, free, size, told] of cases) {
    const w = new DiskWatch();
    w.saw(of(free, size), 0);
    assert.equal(w.says !== null, told, name);
  }
  // It ends only when there is clearly more, so that nobody hears of it again and again.
  const w = new DiskWatch();
  for (const [free, told] of [
    [49, true],
    [55, true],
    [61, false],
    [55, false],
  ] as const) {
    w.saw(of(free, 500), 0);
    assert.equal(w.says !== null, told, `${free}`);
  }
  // Without the size nothing is said: a small number alone tells nobody how large the disk is.
  w.saw({ loadPerCore: 0, freeDiskBytes: 6 * GB }, 0);
  assert.equal(w.says, null);
});

test('disk.fills: a file that grows by 160 GB a day is told while there are days left', () => {
  const grows = (h: number): number => 1000 - (160 / 24) * h;
  assert.equal(after(23, grows), null, 'a day has to be known first');
  assert.equal(after(24, grows), null, 'there are more than five days left');
  assert.match(
    after(36, grows) ?? '',
    /fills up: 760 GB of 2000 GB are free\. It lost about 160 GB in the last day, and would be full in about 5 days\./,
  );
  assert.equal(
    after(48, (h) => (h < 30 ? 700 : 400)),
    null,
    'one large copy goes on nowhere',
  );
  assert.equal(
    after(48, (h) => (h % 2 === 0 ? 400 : 700)),
    null,
    'nor does what comes and goes',
  );
});

test('disk.fills: a volume with a limit of its own is told of by itself', () => {
  const w = new DiskWatch();
  w.saw(of(900, 2000, 9), 0);
  assert.equal(
    w.says,
    'Of the room that is set aside for what Xinu Bot knows and makes, 9 GB are left. ' +
      'With less than 5 GB Xinu Bot makes no files and opens no web pages.',
  );
  w.saw(of(900, 2000, 30), 0);
  assert.equal(w.says, null);
});

test('disk.fills: Health says it as long as it is so, and one notice a week names what is ours', async (t) => {
  let asked = 0;
  const ours = fakeModule('ours', {
    wire: (h) =>
      h.provide('makesRoom', {
        clear: () => Promise.reject(new Error('nothing is cleared that early')),
        largest: () => {
          asked += 1;
          return Promise.resolve(['The Macs of your bots: 61.0 GB']);
        },
      }),
  });
  const x = await engineStart(t, { more: [ours] });
  // A notice needs a conversation to stand in.
  x.thread();
  const told = (): string[] =>
    x
      .cards('notice')
      .filter((c) => c.body['code'] === 'disk_filling')
      .map(({ body: { text } }) => (typeof text === 'string' ? text : ''));
  const goesOn = async (ms: number): Promise<void> => {
    await x.clock.advance(ms);
    await rest();
  };
  x.host = of(150, 1745);
  await goesOn(MINUTE);
  assert.equal(told().length, 1);
  const lines = told()[0]?.split('\n') ?? [];
  assert.match(lines[0] ?? '', /fills up: 150 GB of 1745 GB are free\./);
  assert.equal(lines[2], 'The Macs of your bots: 61.0 GB');
  assert.match(lines.at(-1) ?? '', /System Settings/);
  assert.deepEqual(x.e.host.health(), [{ component: 'disk', state: 'degraded', detail: lines[0] }]);
  // Nothing stops for it.
  x.e.quotas.assertRoom('files');
  assert.equal(x.e.host.room, 'enough');

  // A daemon that starts again says it no second time.
  await x.crash();
  await goesOn(MINUTE);
  assert.deepEqual([told().length, asked], [1, 1]);
  assert.equal(x.e.host.health().length, 1);
  x.host = of(900, 1745);
  await goesOn(MINUTE);
  assert.deepEqual(x.e.host.health(), []);
  x.host = of(150, 1745);
  await goesOn(8 * DAY);
  assert.equal(told().length, 2, 'it is so again a week later');
});
