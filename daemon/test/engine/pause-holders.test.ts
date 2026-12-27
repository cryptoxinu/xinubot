import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import {
  type Holder,
  expectedBackAt,
  holdsOf,
  isParking,
  isPaused,
  isPausedForUpdate,
} from '../../src/engine/rows.ts';
import { PARK_MS } from '../../src/engine/lease.ts';
import { registerResumeGuard } from '../../src/engine/registry.ts';
import { type EngineTest, GB, atWork, engineStart, rest } from '../support/engine-start.ts';
import { DEVICE } from '../support/temp-store.ts';

const MINUTE = 60_000;
const BY: Readonly<Record<Holder, string>> = {
  ...{ owner: DEVICE, update: 'update', restart: 'restart', power: 'power' },
};
const ALL = Object.keys(BY) as Holder[];
const WORDS: Readonly<Record<Holder | 'disk', RegExp>> = {
  owner: /Your own pause still stands\./,
  update: /A new version is being put in place/,
  restart: /The Mac is about to be restarted\./,
  power: /The battery of this Mac is nearly empty\./,
  disk: /The disk is full/,
};
const read = <T>(x: EngineTest, fn: (r: Parameters<typeof isPaused>[0]) => T): T => x.store.readTx(fn);
const holders = (x: EngineTest): Holder[] => read(x, (r) => holdsOf(r).map((h) => h.holder));
const held = (x: EngineTest): string | null => read(x, (r) => x.e.pauseSwitch.stillHeld(r));

/** The switch, and the seconds that what is on its way has. */
async function put(x: EngineTest, on: boolean, holder: Holder, backAt?: number): Promise<void> {
  const done = x.e.pauseSwitch.set(on, BY[holder], backAt);
  await rest();
  await x.clock.advance(PARK_MS + 1000);
  await done;
}
/** A question of the owner begins only when nobody holds anything. */
async function answers(x: EngineTest): Promise<boolean> {
  const run = x.say(x.thread(), 'Are you there?');
  await rest();
  return x.run(run).state === 'succeeded';
}

test('pause.holders: of every two, in both orders, each lets go of its own hold alone', async (t) => {
  for (const first of ALL)
    for (const second of ALL.filter((h) => h !== first))
      for (const leaves of [first, second])
        await t.test(`${first}, then ${second}, and ${leaves} lets go`, async (t) => {
          const x = await engineStart(t);
          await put(x, true, first);
          await put(x, true, second);
          const stays = leaves === first ? second : first;
          // Whoever holds nothing changes nothing.
          for (const other of ALL.filter((h) => h !== first && h !== second)) await put(x, false, other);
          assert.deepEqual(new Set(holders(x)), new Set([first, second]));

          await put(x, false, leaves);
          assert.deepEqual([holders(x), x.e.paused], [[stays], true]);
          const words = held(x) ?? '';
          assert.match(words, WORDS[stays]);
          assert.doesNotMatch(words, WORDS[leaves]);
          assert.equal(x.events('system.resumed').length, 0);
          assert.equal(x.events('system.paused').at(-1)?.['by'], BY[stays], 'who holds it now');
          assert.equal(await answers(x), false);
          // It outlasts the process.
          await x.crash();
          assert.deepEqual([holders(x), x.e.paused], [[stays], true]);

          await put(x, false, stays);
          assert.deepEqual([holders(x), held(x), x.e.paused], [[], null, false]);
          assert.equal(x.events('system.resumed').length, 1);
          assert.equal(await answers(x), true);
        });
});

test('pause.holders: a full disk holds beside every other one, and ends with the room alone', async (t) => {
  for (const holder of ALL)
    for (const leaves of ['disk', holder] as const)
      await t.test(`${holder} and the disk, and ${leaves} lets go first`, async (t) => {
        const x = await engineStart(t);
        const disk = async (bytes: number): Promise<void> => {
          x.host.freeDiskBytes = bytes;
          await x.clock.advance(MINUTE);
          await rest();
        };
        await disk(1000);
        await put(x, true, holder);
        assert.match(held(x) ?? '', WORDS.disk);
        assert.match(held(x) ?? '', WORDS[holder]);
        const go = async (which: Holder | 'disk'): Promise<void> => {
          if (which === 'disk') await disk(100 * GB);
          else await put(x, false, which);
        };
        const run = x.say(x.thread(), 'Are you there?');
        await go(leaves);
        assert.match(held(x) ?? '', WORDS[leaves === 'disk' ? holder : 'disk']);
        assert.equal(x.run(run).state, 'queued');
        await go(leaves === 'disk' ? holder : 'disk');
        await x.clock.advance(MINUTE);
        await rest();
        assert.deepEqual([held(x), x.run(run).state], [null, 'succeeded']);
      });
});

test('pause.holders: the time of a restart stays while its hold does, and goes with it', async (t) => {
  const x = await engineStart(t);
  const at = x.clock.now() + 10 * MINUTE;
  const expected = (): number | null => read(x, (r) => expectedBackAt(r, x.clock.now()));
  await put(x, true, 'power');
  await put(x, true, 'restart', at);
  assert.deepEqual([expected(), read(x, isParking)], [at, true]);
  await put(x, true, 'owner');
  assert.deepEqual([expected(), read(x, isParking)], [at, false]);
  await put(x, false, 'power');
  assert.equal(expected(), at);
  await put(x, false, 'restart');
  assert.deepEqual([expected(), holders(x)], [null, ['owner']]);
});

test('pause.holders: what a guard forbids passes to the owner, and whoever let go is not stuck', async (t) => {
  let isBarred = true;
  const x = await engineStart(t, {
    wire: () =>
      registerResumeGuard('test', () => (isBarred ? { reason: 'unread', text: 'nobody has read it' } : null)),
  });
  await put(x, true, 'restart', x.clock.now() + 10 * MINUTE);
  await assert.rejects(x.e.resume(DEVICE), { code: 'conflict' }, 'the owner hears why not');
  assert.deepEqual(holders(x), ['restart']);
  await put(x, false, 'restart');
  assert.deepEqual(holders(x), ['owner']);
  assert.match(held(x) ?? '', /until you choose “Resume”/);
  await assert.rejects(x.e.resume(DEVICE), { code: 'conflict' });
  isBarred = false;
  await x.e.resume(DEVICE);
  assert.equal(x.e.paused, false);
});

test('pause.holders: a pause of which nobody is known is the owner’s, and stays theirs beside another', async (t) => {
  const x = await engineStart(t);
  x.tx((tx) => tx.prepare("UPDATE meta SET value = '1' WHERE key = 'paused'").run());
  await put(x, true, 'power');
  await put(x, false, 'power');
  assert.deepEqual(holders(x), ['owner']);
  await put(x, false, 'owner');
  assert.equal(x.e.paused, false);
});

test('pause.holders: after a way back the update holds nothing, and what waits is not stopped', async (t) => {
  const x = await engineStart(t);
  await put(x, true, 'update');
  assert.equal(read(x, isPausedForUpdate), true);
  await x.e.pause('way_back');
  assert.deepEqual([holders(x), read(x, isPausedForUpdate)], [['owner'], true]);
  await put(x, false, 'update');
  assert.equal(x.e.paused, true);
  await put(x, false, 'owner');
  assert.equal(x.e.paused, false);
});

/** What is at work when the Mac is to be restarted, up to a crash at a point of the way. */
async function parked(t: TestContext, o: { failsToMark: boolean; crashes: number }): Promise<EngineTest> {
  const x = await engineStart(t);
  const w = await atWork(x);
  if (o.failsToMark) {
    const { store } = x;
    const tx = store.tx.bind(store);
    store.tx = (fn) =>
      tx((s) => {
        const prepare = s.prepare.bind(s);
        s.prepare = (sql) => {
          if (sql.startsWith('UPDATE runs SET lease_owner') && !sql.includes('AND lease_owner = ?'))
            throw new Error('the disk is full');
          return prepare(sql);
        };
        try {
          return fn(s);
        } finally {
          s.prepare = prepare;
        }
      });
  }
  // Only the transaction of the pause has been committed, and nothing after it has run.
  if (!o.failsToMark) x.tx((s) => x.e.pauseSwitch.write(s, true, 'power'));
  else await put(x, true, 'power');
  for (let i = 0; i < o.crashes; i++) await x.crash();
  await put(x, false, 'power');
  await x.clock.advance(MINUTE);
  await rest();
  assert.equal(x.run(w.run.id).recoveries, 0, 'no crash is counted');
  assert.equal(x.run(w.run.id).state, 'succeeded');
  return x;
}

test('pause.parked: it is written with the pause, so a kill right after it is no crash of the run', async (t) => {
  // More often than a run may crash before it is given up.
  await parked(t, { failsToMark: false, crashes: 5 });
});
test('pause.parked: a mark that cannot be written makes no crash of it either', async (t) => {
  await parked(t, { failsToMark: true, crashes: 5 });
});
