import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import type { FixtureMap } from '../support/fake-helper.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import {
  agree,
  cardAbout,
  itIsMine,
  letIn,
  newKey,
  pairAtHost,
  posting,
  setting,
  sides,
  signs,
} from '../support/strangers.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// Whose a device is has one answer: what the daemon holds for the owner's, Xinu Host does as well, and nothing else.

const SEND = '*/*/post.send';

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

/** The owner's phone and another one that they have called theirs, and Xinu Host as the trust feed speaks to it. */
async function withSecond(t: TestContext, fixtures: FixtureMap = {}) {
  const d = await wholeDaemon(t, [], { fixtures });
  await d.thread();
  const second = await letIn(d, d.phone, 'phone');
  await itIsMine(d, second);
  await agree(d, 'both are theirs');
  /** Xinu Host is there again, and gets the whole list. */
  const attach = (before: () => Promise<void>): Promise<void> =>
    d.host.port('trust').attach('host', async (c) => {
      await before();
      if (c.kind === 'device_vouched') d.mac.memory.vouch(c.deviceId, d.mac.secrets);
      else d.mac.memory.hear(`system.${c.kind}`, c as unknown as JsonObject);
    });
  return { d, second, attach };
}

test('whose.slow: what Xinu Host hears late of a device is still true when it is said', async (t) => {
  const { d, second, attach } = await withSecond(t);
  const slow = Promise.withResolvers<void>();
  const heard = attach(() => slow.promise);
  await newKey(d.phone, second);
  slow.resolve();
  await heard;
  await agree(d, 'let in once more while Xinu Host was slow');
  assert.equal(isOwners(d, second), 0);
  await d.phone.answer(cardAbout(d, second, 'open'), { action: 'ack' });
  await agree(d, 'theirs again');
  assert.equal(isOwners(d, second), 1);
});

test('whose.under_way: nothing is said of a device while Xinu Host has its new key and the daemon has not', async (t) => {
  const answers = Promise.withResolvers<void>();
  /** From then on, this one is slow. */
  let slow: WholeDaemon | null = null;
  const { d, second, attach } = await withSecond(t, {
    'system.device_enrol': async (params) => {
      if (slow === null) return undefined;
      slow.mac.memory.hear('system.device_enrol', params as JsonObject);
      await answers.promise;
      return { stored: true };
    },
  });
  slow = d;
  const enrolled = newKey(d.phone, second);
  await until('Xinu Host has the new key', () => d.mac.memory.isAsked(second.id));
  slow = null;
  await attach(() => Promise.resolve());
  const isAsked = d.mac.memory.isAsked(second.id);
  answers.resolve();
  await enrolled;
  assert.equal(isAsked, true);
  await agree(d, 'the daemon has it too');
  assert.equal(isOwners(d, second), 0);
});
