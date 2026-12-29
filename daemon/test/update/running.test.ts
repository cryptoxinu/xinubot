import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, UpdateStatus } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { diskError } from '../../src/errors.ts';
import { isOn } from '../../src/features/switches.ts';
import { UpdateFiles } from '../../src/update/journal.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { tempRoot } from '../support/temp-store.ts';
import { type Updating, isGood, metaOf, takesPhone, updating } from '../support/updating.ts';
import { postTool, rested, says } from '../support/used-daemon.ts';
import { type WholeDaemon, inTwoHalves } from '../support/whole-daemon.ts';
import { fileWork } from './file-work.ts';

const POST: Turn = {
  events: [{ tool_call: { name: 'post', args: { op: 'send', text: 'one' } } }, { stop: 'tool_calls' }],
};

test('file hold: an update waits for a running file up to the same two minutes as for a run', async (t) => {
  const u = await updating(t, []);
  const { d } = u;
  // Finish startup recovery before the clock jump can make it take this job for an abandoned one.
  assert.equal(await d.host.need('file-jobs'), 'ready');
  await fileWork(d);
  let backed = false;
  let pausedAt = -1;
  watchFaults((point) => {
    if (point === 'after_update_backed_up') backed = true;
    if (point === 'before_update_paused') pausedAt = d.host.clock.elapsed();
  });
  t.after(() => watchFaults(null));
  await u.sign();
  await until('the backup ends', () => backed);
  const start = d.host.clock.elapsed();
  await d.waited(60_000);
  const halfway = { pausedAt, state: d.rows('SELECT state FROM file_jobs')[0]?.['state'] };
  await d.waited(61_000);
  await u.asksToInstall();
  assert.deepEqual(halfway, { pausedAt: -1, state: 'running' });
  assert.ok(pausedAt - start >= 120_000);
});

test('an update lets the run that is at work say its last word, and then it pauses', async (t) => {
  const modelClock = new FakeClock();
  const u = await updating(t, [inTwoHalves('The first ', 'and the last word.')], { modelClock });
  const { d } = u;
  const { runId } = await d.phone.send(await d.thread(), 'Say it.');
  await until('the first half', () => d.script.seen.length === 1);
  await u.sign();
  await until('verified', () => u.asked.includes('verify'));
  assert.equal(d.rows('SELECT state FROM runs WHERE id = ?', runId as string)[0]?.['state'], 'running');
  assert.equal(metaOf(d, 'paused'), '0');
  await modelClock.advance(1000);
  assert.equal(await d.settled(runId as string), 'succeeded');
  await u.asksToInstall();
  assert.deepEqual(u.asked, ['order, 0 fetched', 'verify', 'install, paused 1']);
});

test('a long run parks across installation and the same run finishes once', async (t) => {
  const turns = [inTwoHalves('The first ', 'and the last word.')];
  const u = await updating(t, turns, {
    modelClock: new FakeClock(),
  });
  const { d } = u;
  const { runId } = await d.phone.send(await d.thread(), 'Say it.');
  await until('the first half', () => d.script.seen.length === 1);
  await u.sign();
  await until('verified', () => u.asked.includes('verify'));
  d.later(121_000);
  await u.asksToInstall();
  assert.deepEqual(
    d
      .rows('SELECT state, lease_owner FROM runs WHERE id = ?', runId as string)
      .map((r) => [r['state'], r['lease_owner']]),
    [['running', 'parked']],
  );
  turns.splice(0, turns.length, says('I finished the job.'));
  const n = await u.asNew();
  await isGood(n);
  assert.equal(metaOf(n, 'paused'), '0');
  const state = await n.settled(runId as string);
  assert.deepEqual([state, d.script.seen.length, n.script.seen.length], ['succeeded', 1, 1]);
  const replies = n.rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", runId as string);
  assert.equal(replies.filter((r) => String(r['blocks']).includes('I finished the job.')).length, 1);
  assert.match(String(n.rows("SELECT blocks FROM messages WHERE role = 'owner'")[0]?.['blocks']), /Say it\./);
});

test('a signature that comes before a paused start has seen to what was left is not taken for a leftover', async (t) => {
  const u = await updating(t, []);
  const [turn, checked] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  u.check.hold = checked.promise;
  await u.d.phone.change('POST', '/pause');
  const n = await u.asBefore(turn.promise);
  takesPhone(n, u.d);
  const signed = u.sign(n);
  // Two answers later the signature has long come too.
  for (let i = 0; i < 2; i += 1) await n.phone.snapshot();
  turn.resolve();
  assert.deepEqual(await signed, { started: true });
  assert.deepEqual(await n.host.settled(['update']), { update: 'ready' });
  checked.resolve();
  await u.asksToInstall();
  assert.deepEqual(n.rows("SELECT body FROM cards WHERE body LIKE '%update_refused%'"), []);
  assert.deepEqual(u.asked, ['order, 0 fetched', 'verify', 'install, paused 1']);
});

test('R-542: what waits for the yes of the owner waits over the update, and goes on with it on the new build', async (t) => {
  const post = postTool();
  // The account of the model leads to the same place on both builds.
  const u = await updating(t, [POST, says('It is sent.')], { tools: [post] });
  const { d } = u;
  const { runId } = await d.phone.send(await d.thread(), 'Tell them.');
  assert.equal(await d.settled(runId as string), 'needs_owner');
  await u.sign();
  await u.asksToInstall();
  assert.equal(metaOf(d, 'paused'), '1');
  assert.equal(d.rows('SELECT state FROM runs WHERE id = ?', runId as string)[0]?.['state'], 'needs_owner');
  const n = await u.asNew();
  await isGood(n);
  takesPhone(n, d);
  assert.equal(post.ran.length, 0);
  assert.equal(await n.approve(), runId);
  assert.equal(await n.settled(runId as string, 'needs_owner'), 'succeeded');
  assert.equal(post.ran.length, 1);
});

test('R-542: the bots go on during the backup, and stand still only for the copy and the change', async (t) => {
  const u = await updating(t, []);
  const at: string[] = [];
  t.after(() => watchFaults(null));
  watchFaults((now) => {
    if (now.endsWith('update_backed_up') || now.endsWith('update_copied'))
      at.push(`${now} ${String(metaOf(u.d, 'paused'))}`);
  });
  await u.sign();
  await u.asksToInstall();
  assert.deepEqual(at, [
    ...['before_update_backed_up 0', 'after_update_backed_up 0'],
    ...['before_update_copied 1', 'after_update_copied 1'],
  ]);
  // The devices hear a new time when the one that they were told is over and it still takes longer.
  const back = (): number => Number(metaOf(u.d, 'expected_back_at') ?? 0);
  const first = back();
  assert.ok(first > 0);
  u.d.later(5 * 60_000);
  Object.assign(u.seen, { state: 'placing', from: '1.0.0', to: '1.1.0' });
  await until('the new time', () => back() > first);
});

test('R-542: whoever opens the page hears what is there now, also while everything is paused', async (t) => {
  const u = await updating(t, []);
  await u.d.phone.change('POST', '/pause', {});
  const before = (await u.status()).checkedAt ?? 0;
  u.shelf.put('1.2.0');
  u.d.later(11 * 60_000);
  await u.status();
  await until('the look', () => String(metaOf(u.d, 'update_offer')).includes('1.2.0'));
  const s = await u.status();
  assert.equal(s.available?.version, '1.2.0');
  assert.ok((s.checkedAt ?? 0) > before);
});

test('an update waits for the answer to what is just being sent', async (t) => {
  const sent = Promise.withResolvers<void>();
  const post = postTool(sent.promise);
  const u = await updating(t, [POST, says('It is sent.')], { tools: [post] });
  const { d } = u;
  const { runId } = await d.phone.send(await d.thread(), 'Tell them.');
  assert.equal(await d.settled(runId as string), 'needs_owner');
  await d.approve();
  await until('it goes out', () => post.ran.length === 1);
  await u.sign();
  await until('verified', () => u.asked.includes('verify'));
  assert.equal(metaOf(d, 'paused'), '0');
  sent.resolve();
  await u.asksToInstall();
  assert.deepEqual(
    d.rows('SELECT state FROM actions').map((a) => a['state']),
    ['confirmed'],
  );
  assert.equal(await d.settled(runId as string, 'needs_owner'), 'succeeded');
});

test('two updates at once are one, and a pause of the owner in the middle of it stays', async (t) => {
  const u = await updating(t, []);
  const { d } = u;
  let go = (): void => undefined;
  u.check.hold = new Promise((resolve) => (go = resolve));
  const both = await Promise.allSettled([u.sign(), u.sign()]);
  assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  await assert.rejects(u.sign(), { code: 'conflict' });
  await d.phone.change('POST', '/pause', {});
  go();
  await u.asksToInstall();
  assert.deepEqual(u.asked, ['order, 0 fetched', 'verify', 'install, paused 1']);
  assert.equal(u.shelf.images(), 1);
  const n = await u.asNew();
  await isGood(n);
  assert.equal(metaOf(n, 'paused'), '1');
  // The owner says when it goes on.
  const authority = n.phone;
  takesPhone(n, d);
  await authority.change('POST', '/resume', {
    authority: authority.own({ kind: 'resume' }) as unknown as JsonObject,
  });
  assert.equal(metaOf(n, 'paused'), '0');
});

test('the backup is made first, and one that fails stops the update before anything is replaced', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const u = await updating(t, [says('Noted.')], { backup: { root: disk, key: JSON.stringify(key) } });
  const { d } = u;
  await d.ask(await d.thread(), 'remember the word marzipan');
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const before = (await rested(d)).sets.map((s) => s.name);
  rmSync(disk, { recursive: true });
  await u.sign();
  await until('refused', () => u.state() === 'refused');
  assert.equal((await u.status()).state?.reason, 'backup_failed');
  await until('it goes on', () => metaOf(d, 'paused') === '0');
  assert.deepEqual(u.asked, ['order, 0 fetched', 'verify']);
  assert.equal(existsSync(join(d.root, 'previous', 'snapshot')), false);

  mkdirSync(disk);
  await u.sign();
  await u.asksToInstall();
  const after = (await rested(d)).sets.map((s) => s.name);
  assert.ok(after.length > 0 && after.every((name) => !before.includes(name)), 'there is a new set');
});

test('a disk that is full before or in the middle of it stops the update, and nothing of it stays', async (t) => {
  const u = await updating(t, []);
  const { d } = u;
  t.after(() => watchFaults(null));
  const refused = async (): Promise<void> => {
    await u.sign();
    await until('refused', () => u.state() === 'refused' && metaOf(d, 'paused') === '0');
    assert.equal((await u.status()).state?.reason, 'disk_low');
    assert.equal(existsSync(join(d.root, 'previous', 'snapshot')), false);
    assert.equal(u.asked.filter((a) => a.startsWith('install')).length, 0);
  };
  u.disk.free = 1000 ** 3;
  await refused();
  assert.equal(u.shelf.images(), 0, 'it is not even fetched');
  u.disk.free = 1000 ** 4;
  for (const point of ['after_update_fetched', 'before_update_backed_up', 'after_update_copied']) {
    watchFaults((now) => {
      if (now === point) throw diskError(Object.assign(new Error('full'), { code: 'ENOSPC' }));
    });
    await refused();
  }
  watchFaults(null);
  await u.sign();
  await u.asksToInstall();
});

test('what the owner purges after an update is gone from the copy too, and so is its way back', async (t) => {
  const u = await updating(t, [says('Noted.'), POST], { tools: [postTool()] });
  const { d } = u;
  await d.ask(await d.thread(), 'remember the word marzipan');
  await u.sign();
  await u.asksToInstall();
  const n = await u.asNew();
  await isGood(n);
  const copy = join(d.root, 'previous', 'snapshot');
  assert.ok(existsSync(copy));
  await n.host.port('revocationLedger').append({
    ...{ v: 1, kind: 'purge', tombstoneId: '01J00000000000000000000001', at: Date.now() },
    ...{ refs: [], digests: [], gitObjects: [], keepOldSets: false },
  });
  assert.equal(existsSync(copy), false);
});

for (const inTrial of [false, true])
  test(`R-542: a way back that cannot be written down ${inTrial ? 'in the trial ' : ''}ends as refused without a restart, and is taken the next time`, async (t) => {
    const u = await updating(t, []);
    await u.sign();
    await u.asksToInstall();
    const n = await u.asNew(inTrial ? 'watching' : 'good');
    takesPhone(n, u.d);
    const state = (): string => String(metaOf(n, 'update_state'));
    await until('it runs', () => state().includes(inTrial ? '"trial"' : '"good"'));
    // In the trial the owner has paused it before, and that stays theirs.
    if (inTrial) await n.phone.change('POST', '/pause', {});
    const goesBack = (): Promise<JsonObject> =>
      n.phone.change('POST', '/update/back', {
        authority: n.phone.own({ kind: 'rollback', version: '1.0.0' }) as unknown as JsonObject,
      });

    // The disk is full right after the pause, and still when it is written down that nothing came of it.
    const full = (): Error => diskError(Object.assign(new Error('full'), { code: 'ENOSPC' })) as Error;
    const [engine, audit] = [n.host.port('engine'), n.host.port('audit')];
    const [pause, append] = [engine.pause.bind(engine), audit.append.bind(audit)];
    engine.pause = async (...a) => {
      engine.pause = pause;
      await pause(...a);
      throw full();
    };
    let failed = false;
    audit.append = (tx, entry) => {
      if (entry.body['what'] !== 'back_refused') return append(tx, entry);
      audit.append = append;
      failed = true;
      throw full();
    };
    await goesBack();
    await until('the second fault', () => failed);
    assert.match(state(), /"installing"/);
    await n.waited(61_000);
    await until('refused', () => state().includes('"refused"'));
    assert.match(state(), /"disk_low"/);
    assert.equal(metaOf(n, 'paused'), inTrial ? '1' : '0');
    if (inTrial)
      await n.phone.change('POST', '/resume', {
        authority: n.phone.own({ kind: 'resume' }) as unknown as JsonObject,
      });
    assert.equal(metaOf(n, 'paused'), '0');
    assert.equal(u.asked.includes('back'), false);
    await goesBack();
    await until('it is taken', () => u.asked.includes('back'));
  });

test('R-542: what the owner switches off after they signed the way back, until this build ends, is known too', async (t) => {
  const u = await updating(t, []);
  await u.sign();
  await u.asksToInstall();
  // Only a build with a new migration gives the data back, and this one is taken for one.
  const path = join(u.d.root, 'update', 'journal.json');
  const journal = JSON.parse(readFileSync(path, 'utf8')) as { migrations: number };
  writeFileSync(path, JSON.stringify({ ...journal, migrations: journal.migrations - 1 }));
  const n = await u.asNew();
  takesPhone(n, u.d);
  await isGood(n);
  const { previous } = (await n.phone.call('GET', '/update')) as unknown as UpdateStatus;
  const { dataFrom } = previous ?? {};
  assert.ok(dataFrom !== undefined);
  await n.phone.change('POST', '/update/back', {
    authority: n.phone.own({ kind: 'rollback', version: '1.0.0', dataFrom }) as unknown as JsonObject,
  });
  await until('it is taken', () => u.asked.includes('back'));
  const written = (): { taken?: { features?: string[] } } =>
    JSON.parse(readFileSync(join(n.root, 'update', 'back.json'), 'utf8')) as ReturnType<typeof written>;
  assert.equal(written().taken?.features, undefined);
  await n.phone.change('POST', '/features/trackers', { on: false });
  await n.stop();
  assert.deepEqual(written().taken?.features, ['trackers']);
});

/** The build of before runs again after a way back, of which its part for updates reads only once `turn` is over. */
async function cameBack(u: Updating, turn: Promise<void>): Promise<WholeDaemon> {
  await u.d.stop();
  new UpdateFiles(u.d.root).writeBack({
    ...{ v: 1, step: 'agreed', startedAt: 1, from: '1.1.0', to: '1.0.0', swaps: true, minEpoch: 1 },
    taken: { features: ['trackers'] },
  });
  const n = await u.asBefore(turn);
  takesPhone(n, u.d);
  return n;
}
const resumed = (n: WholeDaemon): Promise<JsonObject> =>
  n.phone.change('POST', '/resume', {
    authority: n.phone.own({ kind: 'resume' }) as unknown as JsonObject,
  });

test('R-542: nothing goes on before the build of before has read what the owner had switched off', async (t) => {
  const u = await updating(t, []);
  await u.d.phone.change('POST', '/pause', {});
  const turn = Promise.withResolvers<void>();
  const n = await cameBack(u, turn.promise);
  const uses = (): boolean => n.store.readTx((r) => isOn(r, 'trackers', 'primary'));
  try {
    await assert.rejects(resumed(n), /The way back is not finished yet.*"reason":"update_settles"/);
    assert.equal(uses(), true);
  } finally {
    turn.resolve();
  }
  await until('it is switched off again', () => !uses() && metaOf(n, 'update_again') === undefined);
  await resumed(n);
  assert.equal(metaOf(n, 'paused'), '0');
});

test('R-542: after a way back only the owner lets the bots go on, and no later update that comes to nothing', async (t) => {
  const u = await updating(t, []);
  const n = await cameBack(u, Promise.resolve());
  await until('it is back', () => String(metaOf(n, 'update_state')).includes('"went_back"'));
  await until('it is switched off again', () => metaOf(n, 'update_again') === undefined);
  assert.equal(metaOf(n, 'paused'), '1');
  u.disk.free = 1000 ** 3;
  await u.sign(n);
  await until('refused', () => String(metaOf(n, 'update_state')).includes('"refused"'));
  assert.equal(metaOf(n, 'paused'), '1');
  await resumed(n);
  assert.equal(metaOf(n, 'paused'), '0');
});

for (const [status, after, install] of [
  [404, 1, false],
  [401, 1, false],
  [503, 1, true],
  [503, 120_000, false],
] as const)
  test(`the last proof answers ${status} after ${after}ms`, async (t) => {
    const u = await updating(t, []);
    t.after(() => watchFaults(null));
    watchFaults((at) => {
      if (at !== 'after_update_copied') return;
      u.shelf.proofStatus(u.entry.version, status);
      u.d.later(after);
    });
    await u.sign();
    if (install) return u.asksToInstall();
    await until('the old build continues', () => u.state() === 'refused' && metaOf(u.d, 'paused') === '0');
    assert.equal((await u.status()).state?.reason, status === 404 ? 'withdrawn' : 'not_reached');
    assert.ok(!u.asked.some((a) => a.startsWith('install')));
  });
