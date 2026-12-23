import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { paired } from '../support/paired.ts';
import { Refused, until } from '../support/scripted-client.ts';

const unsent = (text: string): JsonObject => ({ text, ranges: [], attachments: [] });

test('state.rules: one of two texts from one rev is stored, the other is told', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const key = `unsent:${g.thread()}`;
  const [a, b] = await Promise.allSettled([
    phone.putState(key, unsent('from the phone'), 0),
    mac.putState(key, unsent('from the Mac'), 0),
  ]);
  const [won, lost] = a.status === 'fulfilled' ? [a, b] : [b, a];
  assert.ok(won.status === 'fulfilled' && lost.status === 'rejected');
  assert.equal(won.value['rev'], 1);
  const { code, answer } = lost.reason as Refused;
  assert.equal(code, 'conflict');
  assert.deepEqual(answer.body['details'], { rev: 1, value: won.value['value'] });

  // A repeat after a lost answer is no conflict and no second change.
  const mine = won.value['value'] as JsonObject;
  assert.deepEqual(await phone.putState(key, mine, 0), won.value);
  await phone.readState(0);
  assert.deepEqual(phone.state(), { [key]: mine });
  await mac.putState(key, null, 1);
  await phone.readState();
  assert.deepEqual(phone.state(), { [key]: null });
});

test('state.rules: a read mark only rises, and names nothing that is still to come', async (t) => {
  const { g, phone } = await paired(t);
  const thread = g.thread();
  const { seq } = await phone.send(thread, 'hello');
  const key = `read:${thread}`;
  assert.equal((await phone.putState(key, { seq: Number(seq) }))['rev'], 1);
  const lower = await phone.putState(key, { seq: 1 });
  assert.deepEqual([lower['rev'], lower['value']], [1, { seq }]);
  await assert.rejects(phone.putState(key, { seq: 9999 }), { code: 'invalid_argument' });
  await assert.rejects(phone.putState(key, { seq: 'x' }), { code: 'invalid_argument' });
  await assert.rejects(phone.putState(`read:thr_${'0'.repeat(26)}X`, { seq: 1 }), { code: 'not_found' });
  await assert.rejects(phone.putState('anything', 1), { code: 'invalid_argument' });
  await assert.rejects(phone.putState('roster', { nonsense: true }), { code: 'invalid_argument' });
});

test('state.rules: an old epoch, a command line, and no value in a log or an event', async (t) => {
  const { g, phone, add } = await paired(t);
  const cli = await add('cli');
  const key = `unsent:${g.thread()}`;
  const canary = 'papaya-in-the-composer';
  await phone.putState(key, unsent(canary));
  await assert.rejects(cli.putState(key, unsent('x')), { code: 'policy_blocked' });
  await cli.readState(0);
  assert.deepEqual(cli.state()[key], unsent(canary), 'it may read');
  const stale = phone.call('PUT', `/state/${key}`, { baseRev: 1, value: null }, { epoch: 0 });
  await assert.rejects(stale, { code: 'stale_epoch' });
  await assert.rejects(phone.putState(key, unsent('other'), 0), { code: 'conflict' });
  assert.ok(!g.f.lines.some((l) => l.includes(canary)));
  assert.ok(!JSON.stringify(g.rows('SELECT payload FROM events')).includes(canary));
  assert.ok(!JSON.stringify(g.audit.entries).includes(canary));
  assert.deepEqual(g.rows('SELECT client_op_id FROM client_ops'), []);
});

test('state.composer_rev: only the revision that was sent is cleared', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  await phone.connect();
  const thread = g.thread();
  const key = `unsent:${thread}`;
  await phone.putState(key, unsent('hello'));
  await mac.putState(key, unsent('hello, and more'), 1);
  await phone.send(thread, 'hello', { composerRev: 1 });
  await mac.readState(0);
  assert.deepEqual(mac.state()[key], unsent('hello, and more'));
  await mac.send(thread, 'hello, and more', { composerRev: 2 });
  await until(() => phone.state()[key] === null, 'the cleared text');
  await mac.readState();
  assert.equal(mac.state()[key], null);
  assert.equal(g.rows('SELECT id FROM messages').length, 2);
});

test('message.stop_word: stops the run and starts none', async (t) => {
  const { g, phone } = await paired(t);
  const thread = g.thread();
  const { runId } = await phone.send(thread, 'write a long letter');
  assert.deepEqual(g.engine.told, [`notify ${thread}`]);
  const stop = await phone.send(thread, 'stop');
  assert.deepEqual(Object.keys(stop).sort(), ['messageId', 'runId', 'seq']);
  assert.equal(stop['runId'], runId);
  assert.equal(g.engine.told[1], `cancel ${runId as string} ${phone.id}`);
  assert.deepEqual(g.rows('SELECT state FROM runs'), [{ state: 'cancelled' }]);
  const [row] = g.rows('SELECT run_id FROM messages ORDER BY id DESC LIMIT 1');
  assert.equal(row?.['run_id'], runId, 'the run has read it');
  const next = await phone.send(thread, 'stop at the bakery');
  assert.notEqual(next['runId'], runId);
  assert.equal(g.engine.told.at(-1), `notify ${thread}`);
});

test('state.changed_first: goes ahead of all the text that a slow client has not read', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  await phone.sync();
  await phone.connect();
  await phone.readState();
  const thread = g.thread();
  await until(() =>
    g.host
      .port('devices')
      .list()
      .some((d) => d.presence !== 'offline'),
  );
  // More text than its socket takes, and then two changes of one key, all before the socket has sent anything on.
  const deltas = g.host.port('deltas');
  const text = 'x'.repeat(1024);
  const key = `read:${thread}`;
  for (let i = 0; i < 900; i++) deltas.push({ threadId: thread, messageId: 'msg_1', blockIndex: 0, text });
  for (const seq of [1, 2]) g.host.store.tx((tx) => tx.putState({ key, value: { seq }, deviceId: mac.id }));
  await until(() => phone.frames('state.changed').length > 0 && phone.frames('message.delta').length === 900);
  const order = phone.frames().map((f) => f.frame['type']);
  const at = order.indexOf('state.changed');
  const after = order.slice(at).filter((x) => x === 'message.delta').length;
  assert.ok(after > 100, `it left before ${after} waiting deltas`);
  assert.equal(phone.frames('state.changed').length, 1, 'of one key only the newest is kept');
  assert.deepEqual(phone.state()[`read:${thread}`], { seq: 2 });
});

test('state.lost_frame: what a client missed it reads after its cursor, a deletion too', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const keys = [`unsent:${g.thread()}`, `unsent:${g.thread()}`] as const;
  await phone.connect();
  await mac.connect();
  await until(() => phone.cursor > 0 && mac.cursor > 0);
  await phone.putState(keys[0], unsent('one'));
  await phone.putState(keys[1], unsent('two'));
  await until(() => Object.keys(mac.state()).length === 2 && Object.keys(phone.state()).length === 2);
  phone.drop();
  await mac.putState(keys[0], null);
  await mac.putState(keys[1], unsent('two and a half'));
  await phone.resume();
  await until(() => mac.state()[keys[0]] === null);
  assert.deepEqual(phone.state(), mac.state());
  assert.equal(phone.state()[keys[0]], null);
});

test('presence.memory_only: active until idle or the last socket ends, and nowhere on the disk', async (t) => {
  const { g, phone, add } = await paired(t);
  const cli = await add('cli');
  const active = (): string[] =>
    g.host
      .port('presence')
      .active()
      .map((p) => `${p.deviceId} ${p.canApprove}`);
  const shown = async (): Promise<unknown> => {
    const { devices } = await cli.call('GET', '/devices');
    return (devices as JsonObject[]).find((d) => d['id'] === phone.id)?.['presence'];
  };
  assert.equal(await shown(), 'offline');
  await phone.connect();
  await until(() => phone.cursor > 0);
  assert.equal(await shown(), 'idle');
  phone.presence('active', 'Asia/Tokyo');
  await until(() => active().length === 1);
  assert.deepEqual(active(), [`${phone.id} true`]);
  assert.equal(await shown(), 'active');
  assert.deepEqual(g.rows('SELECT time_zone FROM devices WHERE id = ?', phone.id), [
    { time_zone: 'Asia/Tokyo' },
  ]);
  phone.presence('idle', 'not a zone');
  await until(() => active().length === 0);
  assert.deepEqual(g.rows('SELECT time_zone FROM devices WHERE id = ?', phone.id), [
    { time_zone: 'Asia/Tokyo' },
  ]);

  phone.presence('active');
  await until(() => active().length === 1);
  phone.drop();
  await until(() => active().length === 0);
  await phone.connect();
  phone.presence('active');
  await until(() => active().length === 1);
  await g.restart();
  assert.deepEqual(active(), []);
  assert.ok(!JSON.stringify(g.rows('SELECT payload FROM events')).includes('"active"'));

  // A command line reports none, and nobody sends anything else.
  await cli.connect();
  await until(() => cli.cursor > 0);
  cli.presence('active');
  await until(() => cli.closed !== null);
  assert.equal(cli.closed?.code, 1008);
});

test('presence.memory_only: the owner acts by a message or an answer, not by reading', async (t) => {
  const { g, phone } = await paired(t);
  const acted = (): unknown =>
    g.rows('SELECT last_owner_act_at AS at FROM devices WHERE id = ?', phone.id)[0]?.['at'];
  const thread = g.thread();
  await phone.sync();
  await phone.connect();
  phone.presence('active');
  await phone.putState(`read:${thread}`, { seq: 1 });
  assert.equal(acted(), null);
  await g.clock.advance(1000);
  await phone.send(thread, 'hello');
  assert.equal(acted(), g.clock.now());
});
