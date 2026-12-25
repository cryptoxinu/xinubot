import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { cardAbout, itIsMine, letIn, pairAtHost, posting, setting, signs } from '../support/strangers.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// Whose a device is has one answer: what the daemon holds for the owner's, Xinu Host does as well, and nothing else.

const SEND = '*/*/post.send';

/** Each device that is paired, as the daemon sees it and as Xinu Host does. */
const sides = (d: WholeDaemon): { daemon: Json; host: Json } => {
  const all = d.rows("SELECT id, is_owners FROM devices WHERE state = 'enrolled' ORDER BY id");
  return {
    daemon: Object.fromEntries(all.map((x) => [String(x['id']), x['is_owners'] === 1])),
    host: Object.fromEntries(all.map((x) => [String(x['id']), !d.mac.memory.isAsked(String(x['id']))])),
  };
};
/** Xinu Host hears of an answer a moment after it was given. */
async function agree(d: WholeDaemon, after: string): Promise<void> {
  const same = (): boolean => {
    const { daemon, host } = sides(d);
    return JSON.stringify(daemon) === JSON.stringify(host);
  };
  const end = Date.now() + 5_000;
  while (!same() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  const { daemon, host } = sides(d);
  assert.deepEqual(host, daemon, after);
}
const isOwners = (d: WholeDaemon, x: ScriptedDevice): unknown =>
  d.rows('SELECT is_owners FROM devices WHERE id = ?', x.id)[0]?.['is_owners'];
/** The first Mac of an installation, by its offer at Xinu Host. That gives it no approval key. */
async function macAtHost(d: WholeDaemon): Promise<ScriptedDevice> {
  const it = d.device('mac');
  it.daemonPub = d.phone.daemonPub;
  const pairing = d.host.port('pairing');
  // It is there before anybody can approve.
  const active = d.rows("SELECT key_id FROM approval_keys WHERE state = 'active'").map((k) => k['key_id']);
  const be = (state: string): void => {
    d.store.tx((x) =>
      x
        .prepare('UPDATE approval_keys SET state = ? WHERE key_id IN (SELECT value FROM json_each(?))')
        .run([state, JSON.stringify(active)]),
    );
  };
  be('retired');
  const { pairingId, deviceId } = pairing.openOffer(it.offer());
  be('active');
  const said = pairing.confirmOffer(pairingId, 'tag');
  await it.raw('POST', '/pair/complete', it.answerPairing(deviceId, true), { unsigned: true });
  assert.equal(await said, 'active');
  await it.wait();
  await it.call('GET', '/inbox');
  return it;
}
/** A device that is there already gets another approval key through this one. */
async function newKey(by: ScriptedDevice, it: ScriptedDevice): Promise<void> {
  await by.enrol(it.offer({ approve: true }));
  await it.call('GET', '/inbox');
}

test('whose.every_way: Xinu Host counts the devices that the daemon calls the owner’s, whatever way they came', async (t) => {
  /** Xinu Host has taken the enrolment, and its answer is lost. */
  let isLost = false;
  let d!: WholeDaemon;
  const lost = (params: Json): Json | undefined => {
    if (!isLost) return undefined;
    d.mac.memory.hear('system.device_enrol', params as JsonObject);
    return { error: 'tool_failed' };
  };
  d = await wholeDaemon(t, [], { tools: [posting()], fixtures: { 'system.device_enrol': lost } });
  await d.thread();
  await agree(d, 'the first phone, at Xinu Host');

  const mac = await macAtHost(d);
  await agree(d, 'a Mac at Xinu Host');
  await newKey(d.phone, mac);
  await agree(d, 'the Mac from Xinu Host gets its key through the phone');
  assert.equal(isOwners(d, mac), 1);
  await signs(d, mac, setting(SEND, 'block'));

  await newKey(mac, d.phone);
  await agree(d, 'the phone from Xinu Host gets another key through the Mac');
  assert.equal(isOwners(d, d.phone), 1);
  await signs(d, d.phone, setting(SEND, 'always_ask'));

  // Before its first request with the new key the old one signs, there as here.
  const old = d.phone.approve;
  await mac.enrol(d.phone.offer({ approve: true }));
  await agree(d, 'a key that waits for its first use');
  d.phone.approve = old;
  await d.waited(5 * 60_000 + 1);
  await agree(d, 'a key that was never used');

  // One that was paired before anybody noted who let it in (0018), with a key from another device since.
  d.store.tx((x) => x.prepare('UPDATE devices SET vouched_at = NULL WHERE id = ?').run([mac.id]));
  await newKey(d.phone, mac);
  await agree(d, 'one from before, with a new key');

  isLost = true;
  await assert.rejects(d.phone.enrol(mac.offer({ approve: true })));
  isLost = false;
  await agree(d, 'an enrolment that failed here and not there');

  const second = await letIn(d, d.phone, 'phone');
  await agree(d, 'a phone through the phone');
  assert.equal(isOwners(d, second), 0);
  await itIsMine(d, second);
  await agree(d, 'the owner calls it theirs');
  assert.equal(isOwners(d, second), 1);
  await newKey(d.phone, second);
  await agree(d, 'the same one let in once more');
  assert.equal(isOwners(d, second), 0);

  const third = await letIn(d, second, 'mac');
  await agree(d, 'one through a device in question');
  assert.equal(isOwners(d, third), 0);
  await d.phone.answer(cardAbout(d, third), { action: 'ack' });
  await agree(d, 'that one is theirs');
  const other = await pairAtHost(d);
  await agree(d, 'another phone at Xinu Host');
  const cli = d.device('cli');
  await cli.pair(d.host.port('pairing').begin().qr);
  await agree(d, 'a command line at Xinu Host');
  assert.equal(isOwners(d, other), 1);
  await d.phone.change('POST', `/devices/${other.id}/revoke`);
  await agree(d, 'one is gone');

  const before = sides(d).daemon;
  const { root, mac: host } = d;
  await d.stop();
  d = await wholeDaemon(t, [], { again: { root, secrets: Object.fromEntries(host.secrets) } });
  await agree(d, 'a restart');
  assert.deepEqual(sides(d).daemon, before);
  await until('no question was lost', () => isOwners(d, second) === 0);
});
