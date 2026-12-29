import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { POSTS, itIsMine, letIn, posting, says, withStranger } from '../support/strangers.ts';
import { type WholeDaemon, inTwoHalves } from '../support/whole-daemon.ts';

// A device that the owner removes leaves work behind. They see which, and stop it all with one tap (R-578).

const remove = (d: WholeDaemon, it: ScriptedDevice, body = {}): Promise<unknown> =>
  d.phone.change('POST', `/devices/${it.id}/revoke`, body);
const workOf = async (by: ScriptedDevice, it: ScriptedDevice): Promise<unknown> =>
  (await by.call('GET', `/devices/${it.id}/work`))['work'];
const stop = (by: ScriptedDevice, it: ScriptedDevice): Promise<unknown> =>
  by.change('POST', `/devices/${it.id}/stop`);
const stateOf = (d: WholeDaemon, run: string): unknown =>
  d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'];

test('device_work.stops: what a removed device had a part in is named and goes on until the owner stops it', async (t) => {
  const post = posting();
  const { d, mac, threadId } = await withStranger(t, [POSTS, POSTS, POSTS], { tools: [post] });
  await itIsMine(d, mac);
  const said = async (by: ScriptedDevice, thread: string, text: string): Promise<string> => {
    const run = (await by.send(thread, text))['runId'] as string;
    assert.equal(await d.settled(run), 'needs_owner');
    return run;
  };
  const [secret, own] = [await d.thread(), await d.thread()];
  const theirs = await said(mac, threadId, 'Tell them.');
  const hidden = await said(mac, secret, 'Tell her.');
  const mine = await said(d.phone, own, 'Tell the board.');
  d.store.tx((x) => {
    x.prepare("UPDATE threads SET title = 'The club' WHERE id = ?").run([threadId]);
    x.prepare("UPDATE threads SET title = 'The gift', private_to = ? WHERE id = ?").run([mac.id, secret]);
  });
  const work = [{ bot: 'primary', threadId, title: 'The club' }, { bot: 'primary' }];
  assert.deepEqual(
    await workOf(d.phone, mac),
    work,
    'before it goes, without a word of what is private to it',
  );
  assert.deepEqual(await workOf(d.phone, d.phone), [
    { bot: 'primary', threadId: own, title: 'Tell the board.' },
  ]);

  await assert.rejects(stop(d.phone, mac), { code: 'conflict' });
  await remove(d, mac);
  assert.deepEqual(
    [theirs, hidden, mine].map((id) => stateOf(d, id)),
    ['needs_owner', 'cancelled', 'needs_owner'],
    'nobody else could answer what is private to it',
  );
  assert.deepEqual(await workOf(d.phone, mac), work.slice(0, 1), 'and afterwards');

  assert.deepEqual(await stop(d.phone, mac), { stopped: 1 });
  assert.deepEqual(
    [theirs, hidden, mine].map((id) => stateOf(d, id)),
    ['cancelled', 'cancelled', 'needs_owner'],
  );
  assert.deepEqual(
    d.rows('SELECT state FROM actions ORDER BY created_at').map((a) => a['state']),
    ['superseded', 'superseded', 'proposed'],
  );
  assert.deepEqual([await workOf(d.phone, mac), await stop(d.phone, mac)], [[], { stopped: 0 }]);
  // The words stay the owner's: it was their phone, and nothing of it is taken back.
  assert.equal(d.rows('SELECT id FROM devices WHERE disowned_at IS NOT NULL').length, 0);
  await assert.rejects(d.phone.call('GET', '/devices/dev_none/work'), { code: 'not_found' });
});

test('device_work.unread: a word that no run has read yet counts too, at work or in the queue', async (t) => {
  const modelClock = new FakeClock();
  const { d, mac, threadId } = await withStranger(t, [inTwoHalves('One', ' two.'), says('Good morning.')], {
    modelClock,
  });
  await itIsMine(d, mac);
  const run = (await mac.send(threadId, 'MARK-AT-WORK'))['runId'] as string;
  await until('the model answers', () => d.script.seen.length === 1);
  await mac.send(threadId, 'MARK-WHILE-IT-WORKS');
  assert.deepEqual(
    d.rows("SELECT run_id FROM messages WHERE role = 'owner' ORDER BY id").map((m) => m['run_id']),
    [run, null],
  );
  const queued = await d.thread();
  await mac.send(queued, 'MARK-IN-THE-QUEUE');
  await remove(d, mac);
  const talks = ((await workOf(d.phone, mac)) as { threadId: string }[]).map((w) => w.threadId);
  assert.ok(talks.includes(threadId), JSON.stringify(talks));

  await stop(d.phone, mac);
  const active = () => d.rows("SELECT id FROM runs WHERE state IN ('queued', 'running')");
  await until('both have ended', () => active().length === 0);
  assert.equal(stateOf(d, run), 'cancelled');
  assert.deepEqual(await workOf(d.phone, mac), []);
  assert.deepEqual(d.rows("SELECT id FROM messages WHERE role = 'owner' AND run_id IS NULL"), []);
});

test('device_work.with_it: one request takes the trust and stops what the device began', async (t) => {
  const { d, mac, threadId } = await withStranger(t, [POSTS, POSTS], { tools: [posting()] });
  await itIsMine(d, mac);
  const theirs = (await mac.send(threadId, 'Tell them.'))['runId'] as string;
  const mine = (await d.phone.send(await d.thread(), 'Tell the board.'))['runId'] as string;
  for (const run of [theirs, mine]) assert.equal(await d.settled(run), 'needs_owner');
  const states = () => [stateOf(d, theirs), stateOf(d, mine)];

  // Nothing is stopped unless it is said.
  assert.deepEqual(await remove(d, mac, { stop: false }), { deviceId: mac.id });
  assert.deepEqual(states(), ['needs_owner', 'needs_owner']);
  // Of one that is out already it stops the work as well: a tap after an answer that was lost means the same.
  assert.deepEqual(await remove(d, mac, { stop: true }), { deviceId: mac.id, stopped: 1 });
  assert.deepEqual(states(), ['cancelled', 'needs_owner']);
  assert.deepEqual(await workOf(d.phone, mac), []);
});

test('device_work.at_once: what no run has read ends with the trust, and a device that may not remove stops nothing', async (t) => {
  const { d, mac, threadId } = await withStranger(t, [inTwoHalves('One', ' two.')], {
    modelClock: new FakeClock(),
  });
  await itIsMine(d, mac);
  const run = (await mac.send(threadId, 'MARK-AT-WORK'))['runId'] as string;
  await until('the model answers', () => d.script.seen.length === 1);
  await mac.send(threadId, 'MARK-WHILE-IT-WORKS');
  const stranger = await letIn(d, d.phone);
  await assert.rejects(stranger.change('POST', `/devices/${mac.id}/revoke`, { stop: true }), {
    code: 'policy_blocked',
  });
  assert.equal(stateOf(d, run), 'running');

  assert.deepEqual(await remove(d, mac, { stop: true }), { deviceId: mac.id, stopped: 1 });
  await until('it has ended', () => stateOf(d, run) === 'cancelled');
  assert.deepEqual(d.rows("SELECT id FROM messages WHERE role = 'owner' AND run_id IS NULL"), []);
  assert.deepEqual(await workOf(d.phone, mac), []);
});

test('device_work.in_question: a device that the owner is still asked about stops nothing of another one', async (t) => {
  const { d, mac, threadId } = await withStranger(t, [POSTS], { tools: [posting()] });
  await itIsMine(d, mac);
  const run = (await mac.send(threadId, 'Tell them.'))['runId'] as string;
  assert.equal(await d.settled(run), 'needs_owner');
  await remove(d, mac);
  const stranger = await letIn(d, d.phone);
  await assert.rejects(stop(stranger, mac), { code: 'policy_blocked' });
  assert.equal(stateOf(d, run), 'needs_owner');
});
