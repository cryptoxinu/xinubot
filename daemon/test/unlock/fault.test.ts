import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { DaemonModule } from '../../src/host.ts';
import { triesModule } from '../../src/tries/module.ts';
import { unlockModule } from '../../src/unlock/module.ts';
import { GONE, onEnd } from '../support/on-end.ts';
import { OpenApp, isMine } from '../support/open-app.ts';
import { type Paired, paired } from '../support/paired.ts';

// The lock is an addition. Where a part of it fails, everything is as it was before there was one: an order is taken, and
// each act asks for the signature that it always asked for.

const proofs = ({ g }: Paired): unknown[] =>
  g.rows("SELECT proof FROM messages WHERE role = 'owner' ORDER BY n").map((r) => r['proof']);
async function opened(
  t: TestContext,
  lockOff = join(tmpdir(), 'no-such-folder', 'lock-off'),
): Promise<{ p: Paired; app: OpenApp; thread: string }> {
  const p = await paired(t, { modules: [triesModule(), unlockModule({ dir: { lockOff } })] });
  const app = new OpenApp(p.phone, () => p.g.clock.now());
  await app.open();
  return { p, app, thread: p.g.thread() };
}

test('unlock.fault: a lock that cannot be wired stops no daemon', async (t) => {
  const broken: DaemonModule = {
    ...unlockModule(),
    wire() {
      throw new Error('no key');
    },
  };
  const p = await paired(t, { modules: [triesModule(), broken], mayBeShort: true });
  assert.equal(p.g.host.optional('ownerSessions'), null);
  const thread = p.g.thread();
  await p.phone.send(thread, 'hello');
  await p.phone.send(thread, 'by Siri', { way: 'siri' });
  assert.deepEqual(proofs(p), [null, null]);
  await assert.rejects(new OpenApp(p.phone, () => p.g.clock.now()).open());
});

test('unlock.fault: with its tables gone orders are taken, devices come and go, and nothing is held', async (t) => {
  const { p, app, thread } = await opened(t);
  // Past the store, which has the file to itself while it is open.
  await p.g.stop();
  const db = new DatabaseSync(p.g.dir.database);
  for (const table of ['unlock_sessions', 'unlock_devices', 'owner_attempts'])
    db.exec(`ALTER TABLE ${table} RENAME TO gone_${table}`);
  db.close();
  await p.g.restart();
  await app.say(thread, 'still an order');
  await p.phone.send(thread, 'and by Siri', { way: 'siri' });
  assert.deepEqual(proofs(p), [null, null]);
  const mac = await p.add('mac');
  await p.phone.change('POST', `/devices/${mac.id}/revoke`);
  assert.equal(p.g.rows('SELECT state FROM devices WHERE id = ?', mac.id)[0]?.['state'], 'revoked');
});

test('unlock.off: “xinu lock off” at the Mac works while the daemon is down, and every device is told', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'xinu-lock-'));
  onEnd(t, () => rmSync(folder, GONE));
  const lockOff = join(folder, 'lock-off');
  const { p, app, thread } = await opened(t, lockOff);
  await p.g.stop();
  writeFileSync(lockOff, '');
  await p.g.restart();
  // From the first order on, also before the lock's own work has begun.
  await app.say(thread, 'with an old proof');
  assert.deepEqual(proofs(p), [null]);
  await p.g.clock.advance(60_000);
  assert.equal(existsSync(lockOff), false);
  const told = p.g.rows("SELECT body FROM cards WHERE json_extract(body, '$.code') = 'lock_off'");
  assert.equal(told.length, 1);
  // The owner takes the lock up again. Then the same at a daemon that runs: the app hears of it as it opens.
  await set(p, true);
  assert.equal((await p.phone.call('GET', '/lock'))['isOn'], true);
  writeFileSync(lockOff, '');
  assert.equal((await p.phone.call('GET', '/lock'))['isOn'], false);
  assert.equal(existsSync(lockOff), false);
});

test('unlock.off: the owner switches the lock off by a signature, and every order is as before', async (t) => {
  const { p, app, thread } = await opened(t);
  await assert.rejects(p.phone.change('POST', '/lock/settings', {}));
  await set(p, false);
  await app.say(thread, 'with an old proof');
  await p.phone.send(thread, 'by Siri', { way: 'siri' });
  assert.deepEqual(proofs(p), [null, null]);
  assert.equal((await p.phone.call('GET', '/lock'))['isOn'], false);
  await assert.rejects(new OpenApp(p.phone, () => p.g.clock.now()).open(), { code: 'unsupported' });
  const alone = { rootId: 'run_none', space: 'work' } as Parameters<
    ReturnType<typeof sessionsOf>['isPaused']
  >[1];
  assert.equal(
    p.g.host.store.readTx((r) => sessionsOf(p).isPaused(r, alone)),
    false,
    'and what is scheduled runs',
  );
  await set(p, true);
  await new OpenApp(p.phone, () => p.g.clock.now()).open();
});
test('unlock.settings: two devices edit one revision and the later save shows what won', async (t) => {
  const { p } = await opened(t);
  const mac = await p.add('mac');
  isMine(p, mac);
  const sheet = await mac.call('GET', '/lock');
  assert.equal(sheet['rev'], 0);
  await set(p, false);
  const save = (rev: number) =>
    mac.change('POST', '/lock/settings', {
      authority: mac.own({
        kind: 'lock',
        rev,
        isOn: true,
        idleMinutes: 30,
        pausesStanding: false,
      }) as unknown as JsonObject,
    });
  const latest = { rev: 1, isOn: false, idleMinutes: 15, pausesStanding: true };
  await assert.rejects(save(sheet['rev']), { code: 'conflict', details: latest });
  const refreshed = await mac.call('GET', '/lock');
  assert.deepEqual({ ...refreshed, ...latest }, refreshed);
  await save(latest.rev);
  const current = await p.phone.call('GET', '/lock');
  assert.equal(current['rev'], 2);
  assert.equal(current['idleMinutes'], 30);
});

const sessionsOf = (p: Paired) => p.g.host.port('ownerSessions');
const set = async (p: Paired, isOn: boolean): Promise<JsonObject> =>
  p.phone.change('POST', '/lock/settings', {
    authority: p.phone.own({
      ...{ kind: 'lock', isOn, idleMinutes: 15, pausesStanding: true },
      rev: Number((await p.phone.call('GET', '/lock'))['rev']),
    }) as unknown as JsonObject,
  });
