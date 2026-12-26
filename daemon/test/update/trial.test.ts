import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Json, JsonObject, ReleaseEntry } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Build, REPOSITORY, Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';

const PAUSED = "SELECT value FROM meta WHERE key = 'paused'";
const PLANTED = "SELECT count(*) FROM sqlite_schema WHERE name = 'planted'";

/** A paired Mac on 1.0.0 that was signed up to another build, which is not started yet. */
async function signedFor(mac: UpdateMac, shelf: Shelf, build: Build): Promise<ReleaseEntry> {
  mac.builds.set(build.version, build);
  await mac.up();
  if (mac.phone.id === '') await mac.pair();
  const { entry } = shelf.put(build.version);
  await mac.offered(build.version);
  await mac.sign(entry);
  return entry;
}

test('R-542: a build that falls once the bots work on it is left for the one before', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  // It serves and all its parts are well. It falls 200 ms after the pause has ended, in each start.
  await signedFor(mac, shelf, { version: '1.1.0', args: ['--trial', '60000', '--falls', '200'] });
  await mac.hostGoesOn();
  const s = await mac.rests('went_back');
  assert.deepEqual([s.current.version, s.state?.version, s.state?.reason], ['1.0.0', '1.1.0', 'not_good']);
  await mac.settled();
  await mac.down();
  assert.deepEqual(mac.rows(PAUSED), ['0']);
  assert.deepEqual(mac.left(), []);
});

test('R-542: a new build is on trial while the bots work, a pause stops that time, and it may be left with a signature', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  await signedFor(mac, shelf, { version: '1.1.0', args: ['--trial', '1500'] });
  await mac.takes();
  await mac.up();
  const s = await mac.rests('trial');
  assert.equal(s.current.version, '1.1.0');
  await mac.phone.change('POST', '/pause', {});
  // Longer than the trial: it does not end while nothing works.
  await sleep(2500);
  assert.equal(await mac.row(), 'trial');
  assert.equal((await mac.status()).state?.state, 'trial');
  await mac.goBack({ version: '1.0.0' });
  await mac.hostGoesOn();
  const back = await mac.rests('went_back');
  assert.deepEqual([back.current.version, back.state?.reason], ['1.0.0', undefined]);
  await mac.settledBack();
  await mac.down();
  assert.deepEqual(mac.left(), []);
});

test('R-542: a way back that Xinu Host refuses in the trial lets the trial go on', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  await signedFor(mac, shelf, { version: '1.1.0', args: ['--trial', '2000'] });
  await mac.takes();
  await mac.up();
  await mac.rests('trial');
  mac.refuses = { back: 'no_login_item' };
  await mac.goBack({ version: '1.0.0' });
  const s = await mac.rests('refused');
  assert.equal(s.state?.reason, 'no_login_item');
  await mac.rowIs('ok');
  mac.good();
  await mac.rests('good');
});

test('R-542: a build that was good and falls later gives way to the one before, also when that cannot read the data', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  await signedFor(mac, shelf, { version: '1.1.0' });
  await mac.hostGoesOn();
  await mac.rests('good');
  await mac.settled();
  await mac.down();
  await mac.returns();
  const s = await mac.rests('went_back');
  assert.deepEqual([s.current.version, s.state?.reason, s.previous], ['1.0.0', 'not_good', undefined]);
  await mac.settled();
  await mac.down();
  assert.deepEqual(mac.left(), []);

  const other = new UpdateMac(t, shelf);
  await signedFor(other, shelf, await newerSchema(t, '2.0.0'));
  await other.hostGoesOn();
  await other.rests('good');
  await other.settled();
  await other.down();
  await other.returns();
  const waits = await other.status();
  assert.deepEqual([waits.state?.state, waits.current.version], ['waits_for_owner', '1.0.0']);
  assert.ok(waits.previous?.dataFrom !== undefined);
});

test('R-542: a purge during the trial leaves the copy that the way back needs, says so, and is done again on what comes back', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  const build = await newerSchema(t, '2.0.0');
  await mac.up();
  await mac.pair();
  const said = await mac.write('the word marzipan');
  await mac.down();
  await signedFor(mac, shelf, build);
  await mac.takes();
  await mac.up();
  await mac.rests('trial');
  const copy = join(mac.root, 'previous', 'snapshot');
  const files = (): string[] => readdirSync(copy, { recursive: true, encoding: 'utf8' }).sort();
  const held = files();
  assert.ok(held.includes('xinu.db'));
  await mac.purge(said);
  assert.deepEqual(files(), held, 'the whole copy is held');
  assert.match(await mac.told('update_holds_copy'), /still has it/);

  // The new build falls. The one before waits, gets its data back, and the ledger takes the same out of it.
  mac.daemon.child.kill('SIGKILL');
  await mac.daemon.ended;
  await mac.returns();
  const { previous } = await mac.status();
  await mac.goBack(previous as { version: string; dataFrom: number });
  await mac.daemon.ended;
  await mac.up();
  mac.phone.epoch = Number((await mac.daemon.helper.call('daemon.status', {})).epoch);
  await mac.rests('went_back');
  // Nobody knows how far the purge had come in the newer data, and only the owner deletes that.
  assert.equal((await mac.status()).aside?.[0]?.holdsPurged, true);
  assert.match(await mac.told('update_holds_aside'), /Nothing deletes that but you/);
  await mac.down();
  assert.deepEqual(mac.rows(PLANTED), ['0']);
  assert.deepEqual(mac.rows("SELECT id FROM messages WHERE blocks LIKE '%marzipan%'"), []);
  assert.deepEqual(mac.left(), ['previous/aside']);
});

test('R-542: what was purged during the trial goes from the copy when the new build is good, and its way back with it', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  const build = await newerSchema(t, '2.0.0');
  await signedFor(mac, shelf, build);
  await mac.takes();
  await mac.up();
  await mac.rests('trial');
  const said = await mac.write('the word marzipan');
  await mac.purge(said);
  await mac.rowIs('ok');
  mac.good();
  const s = await mac.rests('good');
  assert.equal(s.previous, undefined);
  await mac.settled();
  await mac.down();
  assert.deepEqual(mac.left(), []);
});

test('R-542: while the program of root does not answer the trial takes its time, and its way back stays', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  await signedFor(mac, shelf, await newerSchema(t, '2.0.0'));
  await mac.takes();
  const watching = mac.seen;
  mac.seen = { state: 'none', updater: false, repository: REPOSITORY };
  await mac.up();
  await mac.rowIs('trial');
  await mac.rowIs('ok');
  // Nobody has called it good, and nobody has laid it there by hand.
  assert.equal((await mac.status()).state?.state, 'trial');
  mac.seen = watching;
  mac.good();
  const { previous } = await mac.rests('good');
  assert.equal(previous?.version, '1.0.0');
  assert.ok(previous.dataFrom !== undefined, 'the copy is there');
  await mac.settled();
  await mac.down();
  assert.deepEqual(mac.left(), ['previous/snapshot', 'update/kept.json']);
});

test('R-542: only a way back that is there is offered', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  await signedFor(mac, shelf, { version: '1.1.0' });
  await mac.hostGoesOn();
  assert.equal((await mac.rests('good')).previous?.version, '1.0.0');
  await mac.settled();
  const { repository } = mac.seen;
  // Somebody has installed a build by hand, and the kept one went.
  mac.seen = { state: 'none', updater: true, repository };
  assert.equal((await mac.status()).previous, undefined);
  await assert.rejects(mac.goBack({ version: '1.0.0' }), { code: 'not_found' });
});

test('R-542: without the login item nothing is fetched and nothing closes, and a word that came late is no forgery', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  mac.startsAtLogin = false;
  const entry = await signedFor(mac, shelf, { version: '1.1.0' });
  assert.equal((await mac.rests('refused')).state?.reason, 'no_login_item');
  await mac.settled();
  mac.startsAtLogin = true;
  mac.refuses = { order: 'signature_late' };
  await mac.sign(entry);
  assert.equal((await mac.rests('refused')).state?.reason, 'signature_late');
  await mac.settled();
  assert.equal(shelf.images(), 0);
  assert.deepEqual(
    mac.calls.map((c) => c.method),
    ['order', 'order'],
  );
  await mac.down();
  assert.equal(mac.notice('update_forged'), '');
  assert.match(mac.notice('update_refused'), /Login Items/);
});

/** The owner signs this rule for a tool on the phone. */
async function rule(mac: UpdateMac, key: string, value: Json): Promise<void> {
  const { phone } = mac;
  const items = [{ kind: 'thing_setting', key, value }];
  const asked = await phone.change('POST', '/policy/pending', { items });
  const { pendingId, diff, policyVersion } = asked as Record<'pendingId' | 'diff', string> & {
    policyVersion: number;
  };
  const authority = phone.own({ kind: 'policy', pendingId, diffDigest: sha256Hex(diff), policyVersion });
  await phone.change('POST', '/policy/confirm', { authority: authority as unknown as JsonObject });
}

test('R-542: a way back to older data gives nothing back that the owner took away during the trial', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  const [changed, added] = ['*/*/web.fetch', '*/*/web.search'];
  await mac.up();
  await mac.pair();
  await rule(mac, changed, 'allow');
  await mac.down();
  await signedFor(mac, shelf, await newerSchema(t, '2.0.0'));
  await mac.takes();
  await mac.up();
  await mac.rests('trial');
  await rule(mac, changed, 'block');
  await rule(mac, added, 'block');

  mac.daemon.child.kill('SIGKILL');
  await mac.daemon.ended;
  await mac.returns();
  const { previous } = await mac.status();
  await mac.goBack(previous as { version: string; dataFrom: number });
  await mac.daemon.ended;
  await mac.up();
  mac.phone.epoch = Number((await mac.daemon.helper.call('daemon.status', {})).epoch);
  await mac.rests('went_back');
  const { items } = (await mac.phone.call('GET', '/policy')) as unknown as {
    items: { key: string; value: Json; counts: boolean }[];
  };
  for (const key of [changed, added]) {
    const item = items.find((i) => i.key === key);
    assert.deepEqual([item?.value, item?.counts], ['block', false], key);
  }
});
