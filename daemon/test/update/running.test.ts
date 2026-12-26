import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, ReleaseEntry, UpdateSeen, UpdateStatus } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { diskError } from '../../src/errors.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { tempRoot } from '../support/temp-store.ts';
import { REPOSITORY, Shelf } from '../support/update-lab.ts';
import { provesWith } from '../support/update-proof.ts';
import { postTool, rested, says } from '../support/used-daemon.ts';
import { type WholeDaemon, inTwoHalves, wholeDaemon } from '../support/whole-daemon.ts';

const POST: Turn = {
  events: [{ tool_call: { name: 'post', args: { op: 'send', text: 'one' } } }, { stop: 'tool_calls' }],
};

interface Updating {
  d: WholeDaemon;
  shelf: Shelf;
  entry: ReleaseEntry;
  /** What Xinu Host was asked, in the order of it, with what the store said at that moment. */
  asked: string[];
  seen: UpdateSeen;
  /** Set: Xinu Host checks the build until this is called. */
  check: { hold: Promise<void> | null };
  disk: { free: number };
  sign(on?: WholeDaemon): Promise<JsonObject>;
  status(): Promise<UpdateStatus>;
  state(): string | undefined;
  /** Until the daemon has said "install": what comes then is the work of Xinu Host. */
  asksToInstall(): Promise<void>;
  /** Xinu Host has put the new build in its place, and starts it. */
  asNew(state?: 'good' | 'watching'): Promise<WholeDaemon>;
  /** The same build starts again, and what begins before its part for updates needs until `turn`. */
  asBefore(turn: Promise<void>): Promise<WholeDaemon>;
}

/** A daemon with a model, and a release that it was offered. */
async function updating(
  t: TestContext,
  turns: Turn[],
  o: Parameters<typeof wholeDaemon>[2] = {},
): Promise<Updating> {
  const shelf = await Shelf.open(t);
  const asked: string[] = [];
  const seen: UpdateSeen = { state: 'none', updater: true, repository: REPOSITORY };
  const check: Updating['check'] = { hold: null };
  const disk = { free: 1000 ** 4 };
  const paused = (): string => String(runs.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value']);
  const update = {
    ...{ version: '1.0.0', proves: provesWith(shelf.pub), free: () => Promise.resolve(disk.free) },
    fixtures: {
      'system.update.state': () => ({ ...seen }),
      'system.update.order'() {
        asked.push(`order, ${shelf.images()} fetched`);
        return { ok: true };
      },
      async 'system.update.verify'() {
        await check.hold;
        asked.push('verify');
        return { ok: true };
      },
      'system.update.install'() {
        asked.push(`install, paused ${paused()}`);
        return { ok: true };
      },
      'system.update.back'() {
        asked.push('back');
        return { ok: true };
      },
    },
  } as const;
  const web = { net: shelf.web.net, ca: shelf.web.ca };
  const d = await wholeDaemon(t, turns, { ...o, web, update });
  let runs = d;
  const { entry } = shelf.put('1.1.0');
  const status = async (): Promise<UpdateStatus> =>
    (await d.phone.call('GET', '/update')) as unknown as UpdateStatus;
  const state = (): string | undefined =>
    d.rows("SELECT json_extract(value, '$.state') AS s FROM meta WHERE key = 'update_state'")[0]?.['s'] as
      string | undefined;
  const again = async (
    version: string,
    more: Parameters<typeof wholeDaemon>[2] = {},
  ): Promise<WholeDaemon> => {
    await d.stop();
    runs = await wholeDaemon(t, turns, {
      ...{ ...o, ...more, web, update: { ...update, version } },
      again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) },
    });
    return runs;
  };
  await status();
  await until('the offer', () => d.rows("SELECT 1 FROM meta WHERE key = 'update_offer'").length === 1);
  return {
    ...{ d, shelf, entry, asked, seen, check, disk, status, state },
    sign(on = d) {
      const { version, commit, sha256: digest } = entry;
      const body = { kind: 'release', version, commit, digest } as const;
      return on.phone.change('POST', '/update/start', {
        authority: on.phone.own(body) as unknown as JsonObject,
      });
    },
    asksToInstall: () => until('install', () => asked.some((a) => a.startsWith('install'))),
    async asNew(state = 'good') {
      await d.stop();
      Object.assign(seen, { state, from: '1.0.0', to: '1.1.0', previous: '1.0.0' });
      return again('1.1.0');
    },
    asBefore: (turn) =>
      again('1.0.0', {
        swap: (m) => (m.name !== 'ledger' ? m : { ...m, work: (h, w) => turn.then(() => m.work?.(h, w)) }),
      }),
  };
}
const metaOf = (d: WholeDaemon, key: string): unknown =>
  d.rows('SELECT value FROM meta WHERE key = ?', key)[0]?.['value'];
const isGood = (d: WholeDaemon): Promise<void> =>
  until('good', () => String(metaOf(d, 'update_state')).includes('"good"'));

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

test('a run that does not end is stopped after two minutes, and what the owner wrote stays', async (t) => {
  const u = await updating(t, [inTwoHalves('The first ', 'and the last word.')], {
    modelClock: new FakeClock(),
  });
  const { d } = u;
  const { runId } = await d.phone.send(await d.thread(), 'Say it.');
  await until('the first half', () => d.script.seen.length === 1);
  await u.sign();
  await until('verified', () => u.asked.includes('verify'));
  d.later(121_000);
  await u.asksToInstall();
  assert.equal(await d.settled(runId as string), 'cancelled');
  const n = await u.asNew();
  await isGood(n);
  assert.equal(metaOf(n, 'paused'), '0');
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

/** The phone of the first daemon goes on with this one. */
function takesPhone(n: WholeDaemon, d: WholeDaemon): void {
  const { sign, approve, id, epoch, daemonPub } = d.phone;
  Object.assign(n.phone, { sign, approve, id, epoch, daemonPub });
  // The chance of the test begins anew with each daemon, and this one knows what the phone has signed with before.
  for (let i = 0; i < 200; i += 1) n.phone.nonce();
}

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
