import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { morningItems, morningTold } from '../../src/attention/morning.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { nextLocal, ownerZone } from '../../src/engine/zone.ts';
import { isQuiet } from '../../src/update/night.ts';
import { because, readRelease } from '../../src/update/release.ts';
import { automationApp } from '../support/automation-app.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type Updating, isGood, metaOf, updating } from '../support/updating.ts';
import { says } from '../support/used-daemon.ts';
import { inTwoHalves } from '../support/whole-daemon.ts';
import { fileWork } from './file-work.ts';

const [MINUTE, DAY] = [60_000, 24 * 60 * 60_000];

test('file hold: a night is quiet if a file only waits for an answer or an unlock', async (t) => {
  const { d } = await updating(t, []);
  const move = await fileWork(d);
  const quiet = () => d.store.readTx((r) => isQuiet(r, d.host.clock.now() + 11 * MINUTE));
  assert.equal(quiet(), false);
  move('queued');
  assert.equal(quiet(), true);
  move('review');
  assert.equal(quiet(), true);
});

/** It is noon for the owner, whenever this runs. */
async function atNoon(t: TestContext, turns: Turn[] = [], modelClock?: FakeClock): Promise<Updating> {
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const clockOff = nextLocal(Date.now(), zone, 12, 0) - Date.now();
  const u = await updating(t, turns, { clockOff, ...(modelClock === undefined ? {} : { modelClock }) });
  // What the owner is told stands in a conversation.
  await u.d.thread();
  return u;
}
const now = (u: Updating): number => u.d.host.clock.now();
/** Time goes on until a clock at the owner's shows this. */
async function goesTo(u: Updating, hour: number, minute = 0): Promise<void> {
  const zone = u.d.store.readTx(ownerZone);
  await u.d.waited(nextLocal(now(u), zone, hour, minute) - now(u) + 1000);
}
/** The look of every few minutes, at once and to its end. */
const looks = (u: Updating): Promise<void> => u.d.host.port('updates').night();
/** Looks until it stands so. The first look may come while the order is still on its way. */
async function becomes(u: Updating, state: string): Promise<void> {
  for (let n = 0; n < 500; n += 1) {
    await looks(u);
    if (u.state() === state) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`it never was ${state}, but ${String(u.state())}`);
}
async function signsForTonight(u: Updating): Promise<void> {
  delete u.seen.ordered;
  await u.sign(u.d, { tonight: true });
  await until('the order', () => u.seen.ordered === u.entry.sha256);
}
/** The daemon hears a moment after Xinu Host has the word that it is there, and takes no other until then. */
async function signsForNow(u: Updating): Promise<void> {
  for (let n = 0; ; n += 1) {
    try {
      await u.sign();
      return;
    } catch (e) {
      if (n === 100 || (e as { code?: string }).code !== 'conflict') throw e;
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
}
const notices = (u: Updating, code: string): string[] =>
  u.d
    .rows(
      "SELECT json_extract(body, '$.text') AS text FROM cards WHERE json_extract(body, '$.code') = ?",
      code,
    )
    .map((r) => String(r['text']));
const line = (u: Updating): string[] => u.d.store.readTx(morningItems).map((i) => i.title);

test('tonight: what the owner signs by day is put in place at night, once nothing runs any more', async (t) => {
  const modelClock = new FakeClock();
  const u = await atNoon(t, [inTwoHalves('The first ', 'and the last word.')], modelClock);
  const { d } = u;
  const thread = await d.thread();
  await signsForTonight(u);
  const { state } = await u.status();
  assert.equal(state?.state, 'tonight');
  assert.equal(state.from, nextLocal(now(u), d.store.readTx(ownerZone), 2, 0));
  await goesTo(u, 22);
  await looks(u);
  await goesTo(u, 1, 59);
  await looks(u);
  assert.deepEqual(u.asked, ['order, 0 fetched'], 'nothing is fetched before the night');

  // A bot is at work when the night begins, and the update waits for it. A model that is silent for longer is given up.
  await d.waited(40_000);
  const { runId } = await d.phone.send(thread, 'Say it.');
  await until('the first half', () => d.script.seen.length === 1);
  await goesTo(u, 2);
  await looks(u);
  assert.equal((await u.status()).state?.state, 'tonight');
  await modelClock.advance(1000);
  assert.equal(await d.settled(runId as string), 'succeeded');
  await looks(u);
  assert.deepEqual(u.asked, ['order, 0 fetched'], 'the owner may still be reading');

  await d.waited(11 * MINUTE);
  await looks(u);
  await u.asksToInstall();
  assert.deepEqual(u.asked, ['order, 0 fetched', 'verify', 'install, paused 1'], 'once, with one word');
  const n = await u.asNew();
  await isGood(n);
  assert.match(n.store.readTx(morningItems)[0]?.title ?? '', /1\.1\.0 .* in place/);
});

test('tonight: a night without a quiet hour, or a word that counts no more, installs nothing and says so', async (t) => {
  const u = await atNoon(t);
  await signsForTonight(u);
  await goesTo(u, 1);
  u.d.later(6 * 60 * MINUTE);
  await becomes(u, 'refused');
  assert.equal((await u.status()).state?.reason, 'no_quiet');
  assert.match(notices(u, 'update_refused')[0] ?? '', /no quiet hour.*Nothing was changed/);

  // Xinu Host was started anew. The owner hears it by day, and not after the night.
  await signsForTonight(u);
  delete u.seen.ordered;
  await becomes(u, 'refused');
  assert.equal((await u.status()).state?.reason, 'order_gone');
  assert.equal(notices(u, 'update_refused').length, 2);
  assert.equal(u.shelf.images(), 0);
  assert.ok(!u.asked.some((a) => a !== 'order, 0 fetched'));
});

test('tonight: when the night ends in the middle of the work, nothing is installed, however quiet it is', async (t) => {
  const u = await atNoon(t);
  t.after(() => watchFaults(null));
  // What takes longer than the night, and what may not begin after it any more.
  const steps = [
    ['after_update_backed_up', 'before_update_paused'],
    ['after_update_paused', 'before_update_copied'],
    ['after_update_copied', 'before_update_asked'],
  ] as const;
  for (const [n, [long, next]] of steps.entries()) {
    // By day, or the word would end before this night does.
    await goesTo(u, 12);
    await signsForTonight(u);
    await goesTo(u, 5, 55);
    const passed: string[] = [];
    watchFaults((at) => {
      passed.push(at);
      if (at === long) u.d.later(20 * MINUTE);
    });
    while (u.state() === 'tonight') await looks(u);
    // The copy of the data is a real one, and takes its time where the machine is busy.
    await until('the refusal', () => u.state() === 'refused');
    watchFaults(null);
    assert.ok(passed.includes(long), long);
    assert.ok(!passed.includes(next), `${next} came after the night`);
    assert.equal((await u.status()).state?.reason, 'no_quiet');
    assert.equal(notices(u, 'update_refused').length, n + 1);
    // The bots go on, and nothing of this try is left.
    assert.notEqual(u.d.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'], 1);
    assert.ok(!existsSync(join(u.d.root, 'update', 'staging')));
  }
  assert.ok(!u.asked.some((a) => a.startsWith('install')));
});

/** How the refusal looks to the owner: the bots go on, and one notice says why. */
async function wasTooLate(u: Updating, on = u.d): Promise<void> {
  const row = (key: string): unknown => on.rows('SELECT value FROM meta WHERE key = ?', key)[0]?.['value'];
  await until('the refusal', () => String(row('update_state')).includes('"refused"'));
  assert.match(String(row('update_state')), /"reason":"no_quiet"/);
  await until('the bots go on', () => String(row('paused')) !== '1');
  const told = on.rows("SELECT id FROM cards WHERE json_extract(body, '$.code') = 'update_refused'");
  assert.equal(told.length, 1);
  await until('nothing of it is left', () => !existsSync(join(u.d.root, 'update', 'journal.json')));
}

test('tonight: a Mac that sleeps after our last look at the clock installs nothing in the morning', async (t) => {
  const u = await atNoon(t);
  t.after(() => watchFaults(null));
  await signsForTonight(u);
  const end = nextLocal(now(u), u.d.store.readTx(ownerZone), 6, 0);
  assert.equal(u.order.until, end, 'Xinu Host knows when the night ends');
  await goesTo(u, 5, 55);
  // Written down and on its way to Xinu Host: from here on only that can still refuse.
  watchFaults((at) => {
    if (at === 'before_update_asked') u.d.later(3 * 60 * MINUTE);
  });
  while (u.state() === 'tonight') await looks(u);
  await until('the word of Xinu Host', () => u.asked.length === 3);
  assert.deepEqual(u.asked, ['order, 0 fetched', 'verify', 'too late']);
  await wasTooLate(u);
});

test('tonight: Xinu Host said yes and the Mac slept before the change, so the same build starts again and says why', async (t) => {
  const u = await atNoon(t);
  await signsForTonight(u);
  await goesTo(u, 5, 55);
  while (u.state() === 'tonight') await looks(u);
  await u.asksToInstall();
  // This process ends for the change, which then does not come.
  Object.assign(u.seen, { state: 'staged', from: '1.0.0', to: '1.1.0' });
  const morning = now(u) + 3 * 60 * MINUTE;
  await wasTooLate(u, await u.asBefore(Promise.resolve(), morning - Date.now()));
});

test('tonight: a Xinu Host that does not know the end of a night takes no order for one, and one for now', async (t) => {
  const u = await atNoon(t);
  u.order.isOld = true;
  await u.sign(u.d, { tonight: true });
  await until('the refusal', () => u.state() === 'refused');
  assert.equal(notices(u, 'update_refused').length, 1, 'said by day, and not after the night');
  await goesTo(u, 3);
  await looks(u);
  assert.deepEqual(u.asked, ['order, 0 fetched']);
  await signsForNow(u);
  await u.asksToInstall();
  assert.equal(u.order.until, undefined);
});

test('tonight: the owner takes it back, or signs for now instead', async (t) => {
  const u = await atNoon(t);
  const drop = (): Promise<JsonObject> => u.d.phone.change('DELETE', '/update/tonight', {});
  await assert.rejects(drop(), { code: 'not_found' });
  await signsForTonight(u);
  await drop();
  assert.equal((await u.status()).state, undefined);
  await until('Xinu Host has it no more', () => u.seen.ordered === undefined);
  await goesTo(u, 3);
  await looks(u);
  assert.deepEqual(u.asked, ['order, 0 fetched']);
  // By day again: what is signed for tonight in the night itself may begin at once.
  await goesTo(u, 12);
  await signsForTonight(u);
  await signsForNow(u);
  await u.asksToInstall();
  assert.equal(u.order.until, undefined, 'what the owner wants now has no end');
  assert.equal(u.asked.filter((a) => a.startsWith('install')).length, 1);
  await assert.rejects(drop(), { code: 'not_found' });
});

test('tonight: a line that is down is tried again while the night lasts', async (t) => {
  const u = await atNoon(t);
  t.after(() => watchFaults(null));
  await signsForTonight(u);
  let isDown = true;
  watchFaults((at) => {
    if (at === 'before_update_fetched' && isDown) throw because('not_reached');
  });
  await goesTo(u, 2, 1);
  await looks(u);
  const isWaiting = (): boolean =>
    u.state() === 'tonight' && u.d.rows("SELECT 1 FROM meta WHERE key = 'update_night'").length === 1;
  await until('it waits again', isWaiting);
  assert.deepEqual(notices(u, 'update_refused'), []);
  isDown = false;
  while (u.state() === 'tonight') await looks(u);
  await u.asksToInstall();
  assert.deepEqual(u.asked, ['order, 0 fetched', 'verify', 'install, paused 1']);
});

for (const during of ['backup', 'pause'] as const)
  test(`tonight: stopping during the ${during} leaves the original order to the next start`, async (t) => {
    const u = await atNoon(t);
    const { d } = u;
    await signsForTonight(u);
    const signed = metaOf(d, 'update_night');
    let stopped: Promise<void> | undefined;
    function interrupt(): never {
      stopped = d.host.port('updates').stop();
      throw new Error('the process stopped');
    }
    t.after(() => watchFaults(null));
    watchFaults((at) => {
      if (during === 'backup' && at === 'before_update_backed_up') {
        const backup = d.host.port('backupService');
        t.mock.method(backup, 'state', () => 'ok');
        t.mock.method(backup, 'run', interrupt);
      }
      if (during === 'pause' && at === 'after_update_paused') interrupt();
    });
    await goesTo(u, 2, 1);
    await looks(u);
    await until('the interrupted update', () => stopped !== undefined);
    await stopped;
    watchFaults(null);
    assert.deepEqual(notices(u, 'update_refused'), []);
    assert.equal(metaOf(d, 'update_night'), signed);
    assert.equal(metaOf(d, 'paused'), during === 'pause' ? '1' : '0');
    const again = Promise.withResolvers<void>();
    u.check.hold = again.promise;
    const n = await u.asBefore(Promise.resolve(), now(u) - Date.now());
    try {
      await n.host.settled(['update']);
      assert.equal(metaOf(n, 'paused'), '0');
      assert.equal(metaOf(n, 'update_night'), signed);
      assert.doesNotMatch(String(metaOf(n, 'update_state')), /refused/);
      assert.deepEqual(
        n.rows("SELECT id FROM cards WHERE json_extract(body, '$.code') = 'update_refused'"),
        [],
      );
    } finally {
      again.resolve();
    }
    await u.asksToInstall();
    assert.deepEqual(u.asked, ['order, 0 fetched', 'verify', 'verify', 'install, paused 1']);
    assert.equal(metaOf(n, 'update_night'), undefined);
  });

test('tonight: a proof outage after copying resumes the parked run and due reminder immediately', async (t) => {
  const u = await atNoon(
    t,
    [inTwoHalves('The first ', 'and the last word.'), says('Finished.')],
    new FakeClock(),
  );
  const { d } = u;
  const thread = await d.thread();
  const app = automationApp(d.phone);
  await signsForTonight(u);
  let run = '';
  let copied = false;
  t.after(() => watchFaults(null));
  watchFaults(async (at) => {
    if (at === 'before_update_paused') {
      await app.remind({ text: 'Water the plants', at: '2m' });
      run = (await d.phone.send(thread, 'Say it.'))['runId'] as string;
      await until('the first half', () => d.script.seen.length === 1);
    }
    if (at === 'after_update_copied') {
      assert.equal(d.rows('SELECT lease_owner FROM runs WHERE id = ?', run)[0]?.['lease_owner'], 'parked');
      d.later(121_000);
      u.shelf.proofStatus(u.entry.version, 503);
      copied = true;
    }
  });
  await goesTo(u, 2, 1);
  await looks(u);
  await until('the night still has time', () => copied && u.state() === 'tonight');
  assert.equal(metaOf(d, 'paused'), '0');
  assert.equal(await d.settled(run), 'succeeded');
  await until('the due reminder', () => d.rows("SELECT 1 FROM cards WHERE kind = 'reminder'").length === 1);
  assert.deepEqual(u.asked, ['order, 0 fetched', 'verify']);
});

/** Looks until so many images were asked for, and that try has ended too. */
async function tries(u: Updating, images: number): Promise<void> {
  for (let n = 0; n < 500 && u.shelf.images() < images; n += 1) {
    await looks(u);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await until('it waits again', () => u.state() === 'tonight');
  assert.equal(u.shelf.images(), images);
}

test('tonight: what has come whole is not fetched again for the proof beside it, unless somebody touched it', async (t) => {
  const u = await atNoon(t);
  t.after(() => watchFaults(null));
  await signsForTonight(u);
  let isDown = true;
  watchFaults((at) => {
    if (at === 'after_update_fetched' && isDown) throw because('not_reached');
  });
  const image = join(u.d.root, 'update', 'staging', u.entry.sha256);
  await goesTo(u, 2, 1);
  await tries(u, 1);
  assert.equal(readFileSync(image).length, u.entry.size);
  writeFileSync(image, Buffer.alloc(u.entry.size));
  await tries(u, 2);
  isDown = false;
  while (u.state() === 'tonight') await looks(u);
  await u.asksToInstall();
  assert.equal(u.shelf.images(), 2);
});

test('tonight: an image that waits goes with the word of the owner', async (t) => {
  const u = await atNoon(t);
  t.after(() => watchFaults(null));
  await signsForTonight(u);
  watchFaults((at) => {
    if (at === 'after_update_fetched') throw because('not_reached');
  });
  const staging = join(u.d.root, 'update', 'staging');
  await goesTo(u, 2, 1);
  await tries(u, 1);
  assert.ok(existsSync(join(staging, u.entry.sha256)));
  await u.d.phone.change('DELETE', '/update/tonight', {});
  await until('all is gone', () => u.seen.ordered === undefined && !existsSync(staging));
});

test('tonight: nobody is cut off who sits at the computer of a bot', async (t) => {
  const u = await atNoon(t, [says('Done.')]);
  const { d } = u;
  const { runId } = await d.phone.send(await d.thread(), 'Do it.');
  assert.equal(await d.settled(runId as string), 'succeeded');
  await signsForTonight(u);
  await goesTo(u, 2, 1);
  const stands = (state: string, needs: string | null): void =>
    d.store.tx(
      (tx) =>
        void tx
          .prepare('UPDATE runs SET state = ?, needs = ? WHERE id = ?')
          .run([state, needs, runId as string]),
    );
  stands('needs_owner', 'owner_takeover');
  // The first look may come while the order is still on its way.
  for (let n = 0; n < 20; n += 1) await looks(u);
  assert.equal(u.state(), 'tonight');
  assert.deepEqual(u.asked, ['order, 0 fetched']);
  stands('succeeded', null);
  while (u.state() === 'tonight') await looks(u);
  await u.asksToInstall();
});

test('quiet_line: a release that waits is told once in a morning card, and only a fault in safety speaks', async (t) => {
  const u = await atNoon(t);
  const { d, shelf } = u;
  const look = (): Promise<void> => d.host.port('updates').look();
  const cards = (): number =>
    d.rows("SELECT id FROM cards WHERE json_extract(body, '$.code') LIKE 'update%'").length;
  const before = cards();
  assert.deepEqual(line(u), ['Version 1.1.0 of Xinu Bot is there']);
  d.store.tx(morningTold);
  for (let day = 0; day < 30; day += 1) {
    d.later(DAY);
    await look();
  }
  assert.deepEqual([line(u), cards()], [[], before]);
  shelf.put('1.2.0');
  await look();
  assert.deepEqual(line(u), ['Version 1.2.0 of Xinu Bot is there']);

  shelf.put('1.3.0', { entry: { safety: '1.3.0' } });
  await look();
  await look();
  // The next one brings nothing for safety itself, and the owner knows of what is in it.
  shelf.put('1.4.0', { entry: { safety: '1.3.0' } });
  await look();
  assert.equal(notices(u, 'update_safety').length, 1);
  assert.equal(cards(), before + 1);
  assert.deepEqual(line(u), ['Version 1.4.0 of Xinu Bot is there']);
});

test('quiet_line: a repair of a fault in safety is told on the day it is out, and all else keeps its week', async (t) => {
  const u = await atNoon(t);
  const { d, shelf } = u;
  const offered = async (): Promise<string | undefined> => (await u.status()).available?.version;
  const asked = (): string[] =>
    shelf.web.asked
      .filter((a) => a.host === 'api.github.com')
      .map((a) => a.path.replace(/^.*\/contents/, ''));
  const jobs = d.rows("SELECT schedule FROM system_jobs WHERE name = 'update-safety'");
  assert.deepEqual(
    jobs.map((job) => job['schedule']),
    ['daily@10:10'],
  );
  d.store.tx(morningTold);
  shelf.put('1.2.0');
  const before = asked().length;
  await d.host.port('updates').lookForSafety();
  assert.deepEqual(asked().slice(before), ['/release.json?ref=main']);
  assert.deepEqual([line(u), notices(u, 'update_safety')], [[], []]);
  assert.equal(await offered(), '1.1.0', 'what is no repair waits for the look of the week');

  shelf.put('1.2.1', { entry: { safety: '1.2.1' } });
  await d.host.port('updates').lookForSafety();
  assert.match(notices(u, 'update_safety')[0] ?? '', /^Version 1\.2\.1 .* repairs a fault in its safety/);
  assert.equal(await offered(), '1.2.1');
  await d.host.port('updates').lookForSafety();
  assert.equal(notices(u, 'update_safety').length, 1, 'once');
  assert.deepEqual(line(u), []);
  // One push, and it needs no other: the release stands on its page from now on.
  const pushed = (): unknown[] =>
    d.rows("SELECT channel FROM attention_log WHERE kind LIKE 'update%'").map((r) => r['channel']);
  await until('it is told', () => pushed().length > 0);
  assert.deepEqual(pushed(), ['notify']);
});

test('a release with a field of a later version is still a release', () => {
  const host = {
    ...{ bundleId: 'org.example.host', version: '1.1.0', build: 7, commit: 'c0'.repeat(20) },
    ...{ sha256: 'ab'.repeat(32), size: 5, minMacos: '26.0' },
  };
  assert.deepEqual(readRelease(JSON.stringify({ host: { ...host, later: { any: 1 } } })), host);
  assert.throws(() => readRelease(JSON.stringify({ host: { ...host, size: 'five' } })));
  assert.throws(() => readRelease(JSON.stringify({ host: [host] })));
});
