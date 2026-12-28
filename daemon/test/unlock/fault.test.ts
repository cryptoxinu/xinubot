import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { DaemonModule } from '../../src/host.ts';
import { triesModule } from '../../src/tries/module.ts';
import { unlockModule } from '../../src/unlock/module.ts';
import { OpenApp } from '../support/open-app.ts';
import { type Paired, paired } from '../support/paired.ts';

// The lock is an addition. Where a part of it fails, everything is as it was before there was one: an order is taken, and
// each act asks for the signature that it always asked for.

const proofs = ({ g }: Paired): unknown[] =>
  g.rows("SELECT proof FROM messages WHERE role = 'owner' ORDER BY n").map((r) => r['proof']);
async function opened(t: TestContext): Promise<{ p: Paired; app: OpenApp; thread: string }> {
  const p = await paired(t, { modules: [triesModule(), unlockModule()] });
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

test('unlock.off: the owner switches the lock off by a signature, and every order is as before', async (t) => {
  const { p, app, thread } = await opened(t);
  const set = (isOn: boolean): Promise<JsonObject> =>
    p.phone.change('POST', '/lock/settings', {
      authority: p.phone.own({
        ...{ kind: 'lock', isOn, idleMinutes: 15, alsoPin: false, passcode: false, pausesStanding: true },
      }) as unknown as JsonObject,
    });
  await assert.rejects(p.phone.change('POST', '/lock/settings', {}));
  await set(false);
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
  await set(true);
  await new OpenApp(p.phone, () => p.g.clock.now()).open();
});
const sessionsOf = (p: Paired) => p.g.host.port('ownerSessions');
