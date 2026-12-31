import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { triesModule } from '../../src/tries/module.ts';
import { unlockModule } from '../../src/unlock/module.ts';
import { OpenApp, isMine, typed } from '../support/open-app.ts';
import { type Paired, paired } from '../support/paired.ts';

const MINUTE = 60_000;
/** What an app hears whose session is over: it asks for the face there and then, and sends the same order again. */
const OVER = { code: 'needs_approval', details: { reason: 'app_closed' } };

interface Lab extends Paired {
  thread: string;
  app: (device?: Paired['phone']) => OpenApp;
  /** What is kept of the newest message about whose it is. */
  proof: () => unknown;
}
async function lab(t: TestContext): Promise<Lab> {
  const p = await paired(t, { modules: [triesModule(), unlockModule()] });
  return {
    ...p,
    thread: p.g.thread(),
    app: (device = p.phone) => new OpenApp(device, () => p.g.clock.now()),
    proof: () =>
      p.g.rows("SELECT proof FROM messages WHERE role = 'owner' ORDER BY n DESC LIMIT 1")[0]?.['proof'],
  };
}

test('unlock.session: one look opens the app, and every order in it is proved', async (t) => {
  const { app, thread, proof, phone, g } = await lab(t);
  await phone.send(thread, 'before the first opening');
  assert.equal(proof(), null, 'a device that never opened one is as it was');
  const a = app();
  assert.deepEqual(await a.open(), { state: 'open', sessionId: a.id, idleMinutes: 15 });
  for (let i = 0; i < 5; i++) {
    await a.say(thread, `order ${i}`);
    assert.equal(proof(), `session:${a.id}`);
  }
  await phone.send(thread, 'said to Siri', { way: 'siri' });
  assert.equal(proof(), 'closed:siri', 'without the key of the session the app counts as closed');
  await a.say(thread, 'Siri with the app open', { way: 'siri' });
  assert.equal(proof(), 'session:' + a.id);
  // The iPhone hands on what was said to the Watch. Its open app is no proof of who wears that.
  for (const by of [app(), a]) {
    await by.say(thread, 'said to the Watch', { way: 'watch' });
    assert.equal(proof(), 'closed:watch');
  }
  // The daemon keeps the public half alone.
  const [row] = g.rows('SELECT * FROM unlock_sessions');
  assert.equal(row?.['pub'], a.key.publicKey);
  assert.ok(!JSON.stringify(row).includes(a.key.privateText()));
});

test('unlock.session: a host Mac with approval off can still unlock, but cannot sign settings', async (t) => {
  const { app, g, add } = await lab(t);
  const mac = await add('mac');
  isMine({ g }, mac);
  g.host.store.tx((x) => x.prepare('UPDATE devices SET host_installed = 1 WHERE id = ?').run([mac.id]));
  const a = app(mac);
  assert.equal((await a.open())['state'], 'open');
  await assert.rejects(
    mac.change('POST', '/resume', { authority: mac.own({ kind: 'resume' }) as unknown as JsonObject }),
    { code: 'policy_blocked' },
  );
});

test('unlock.session: an order that found no network counts for a day after it was signed', async (t) => {
  const { app, thread, proof, phone, g } = await lab(t);
  const a = app();
  await a.open();
  const signed = (text: string): JsonObject => {
    const op = randomUUID();
    const blocks = typed(text);
    return { clientOpId: op, blocks, session: a.proof(op, thread, blocks) } as unknown as JsonObject;
  };
  const [first, second] = [signed('on the train'), signed('much later')];
  // The app is closed since: it has dropped the key, and nobody has to tell the daemon.
  await g.clock.advance(23 * 60 * MINUTE);
  await phone.call('POST', `/threads/${thread}/messages`, first);
  assert.equal(proof(), `session:${a.id}`);
  await g.clock.advance(61 * MINUTE);
  // The app has the owner in front of it, so it hears that a look is missing. Nothing is stored.
  const before = g.rows('SELECT id FROM messages').length;
  await assert.rejects(phone.call('POST', `/threads/${thread}/messages`, second), OVER);
  assert.equal(g.rows('SELECT id FROM messages').length, before);
});

test('unlock.session: a phone whose clock is days off orders as any other', async (t) => {
  const { thread, proof, phone, g } = await lab(t);
  for (const off of [-3 * 24 * 60 * MINUTE, 3 * 24 * 60 * MINUTE]) {
    const a = new OpenApp(phone, () => g.clock.now() + off);
    await a.open();
    await a.say(thread, 'on a wrong clock');
    assert.equal(proof(), `session:${a.id}`);
    await g.clock.advance(25 * 60 * MINUTE);
    await assert.rejects(a.say(thread, 'a day later'), OVER);
  }
});

test('unlock.session: correcting the host clock keeps the open app proved without another look', async (t) => {
  const { phone, thread, g, proof } = await lab(t);
  const at = g.clock.now();
  const a = new OpenApp(phone, () => at);
  await a.open();
  g.clock.set(48 * 60 * MINUTE);
  await a.say(thread, 'first order');
  await a.say(thread, 'another order');
  assert.equal(proof(), 'session:' + a.id);
  await g.clock.advance(25 * 60 * MINUTE);
  await assert.rejects(a.say(thread, 'expired'), OVER);
});

test('unlock.session: a clock that is set back gives nobody a session', async (t) => {
  const { app, thread, proof, phone, g } = await lab(t);
  // The daemon takes no request from before its own start.
  await g.clock.advance(180 * MINUTE);
  const a = app();
  await a.open();
  g.clock.set(-60 * MINUTE);
  await a.say(thread, 'the same app');
  assert.equal(proof(), `session:${a.id}`);
  await phone.send(thread, 'without the key', { way: 'siri' });
  assert.equal(proof(), 'closed:siri');
  await assert.rejects(app().say(thread, 'a session that nobody opened'), OVER);
});

test('unlock.session: it outlives a restart of the daemon, and no restore', async (t) => {
  const { app, thread, proof, g } = await lab(t);
  const a = app();
  await a.open();
  await g.restart();
  await a.say(thread, 'after the restart');
  assert.equal(proof(), `session:${a.id}`);
  g.host.store.bumpEpoch('restore', 2);
  // As after the first answer of a daemon that was restored, which names its new epoch.
  a.device.epoch = 2;
  // One look, and the order that was refused goes out as it stands.
  const op = randomUUID();
  const words = typed('after the restore');
  const send = (from: OpenApp): Promise<JsonObject> =>
    a.device.call('POST', `/threads/${thread}/messages`, {
      ...{ clientOpId: op, blocks: words as unknown as JsonObject[] },
      session: from.proof(op, thread, words),
    });
  await assert.rejects(send(a), OVER);
  const b = app();
  await b.open({ opened: b.opened({ epoch: 2 }) });
  await send(b);
  assert.equal(proof(), `session:${b.id}`);
});

test('unlock.session: the daemon keeps the newest openings of a device, and one look sends a refused order on', async (t) => {
  const { app, thread, proof, phone, g } = await lab(t);
  const a = app();
  await a.open();
  for (let i = 0; i < 20; i++) await app().open();
  assert.equal(g.rows('SELECT id FROM unlock_sessions').length, 20);
  const op = randomUUID();
  const words = typed('send Anna the times');
  const send = (from: OpenApp): Promise<JsonObject> =>
    phone.call('POST', `/threads/${thread}/messages`, {
      ...{ clientOpId: op, blocks: words as unknown as JsonObject[] },
      session: from.proof(op, thread, words),
    });
  await assert.rejects(send(a), OVER);
  const b = app();
  await b.open();
  await send(b);
  assert.equal(proof(), `session:${b.id}`);
  assert.equal(g.rows("SELECT id FROM messages WHERE role = 'owner'").length, 1);
});

test('unlock.session: a copied session, a replayed proof and changed words do nothing', async (t) => {
  const { app, add, thread, phone, g } = await lab(t);
  const a = app();
  await a.open();
  const op = randomUUID();
  const blocks = typed('send it to Anna');
  const body = { clientOpId: op, blocks, session: a.proof(op, thread, blocks) } as unknown as JsonObject;
  const path = `/threads/${thread}/messages`;
  const first = await phone.call('POST', path, body);
  // The same request again is the same order: it gets the first answer, and nothing new begins.
  assert.deepEqual(await phone.call('POST', path, body), first);
  assert.equal(g.rows("SELECT id FROM messages WHERE role = 'owner'").length, 1);
  // The proof under another request, over other words, in another talk, or made with another key.
  const before = g.rows('SELECT id FROM messages').length;
  const other = randomUUID();
  const session = a.proof(op, thread, blocks);
  const wrong = { code: 'bad_signature' };
  await assert.rejects(phone.call('POST', path, { ...body, clientOpId: other }), wrong);
  const evil = typed('send it to Mallory') as unknown as JsonObject[];
  await assert.rejects(phone.call('POST', path, { clientOpId: randomUUID(), blocks: evil, session }), wrong);
  await assert.rejects(a.say(g.thread(), 'x', { session }), wrong);
  await assert.rejects(a.say(thread, 'x', { session: a.proof(op, thread, typed('x'), newKey()) }), wrong);
  assert.equal(g.rows('SELECT id FROM messages').length, before);
  // Each of them is on "Who tried", as one line that counts.
  const [seen, ...rest] = g.rows("SELECT * FROM owner_attempts WHERE kind = 'imitator'");
  assert.equal(seen?.['count'], 4);
  assert.equal(rest.length, 0);
  // Another device that has got hold of the whole session, but not of the phone.
  const mac = await add('mac');
  const stolen = randomUUID();
  const copied = { ...body, clientOpId: stolen, session: a.proof(stolen, thread, blocks) };
  await assert.rejects(mac.call('POST', path, copied), OVER, 'a session is good on its own device alone');
});

test('unlock.session: what opens one is a fresh signature of the approval key of that device', async (t) => {
  const { app, add, phone, g } = await lab(t);
  const a = app();
  const opened = a.opened();
  const open = (body: JsonObject, from = phone): Promise<JsonObject> =>
    from.change('POST', '/lock/unlock', { opened: body });
  await assert.rejects(open(a.opened({}, phone.sign)), { code: 'bad_signature' });
  await assert.rejects(open(a.opened({}, newKey())), { code: 'bad_signature' });
  await assert.rejects(open(a.opened({ epoch: 0 })), { code: 'stale_epoch' });
  await assert.rejects(open(a.opened({ expiresAt: g.clock.now() })), { code: 'approval_expired' });
  await assert.rejects(open(a.opened({ sessionPub: 'AAAA' })), { code: 'invalid_argument' });
  const mac = await add('mac');
  await assert.rejects(open(opened, mac), { code: 'policy_blocked' }, 'nobody knows yet whose it is');
  isMine({ g }, mac);
  await assert.rejects(open(opened, mac), { code: 'bad_signature' });
  await open(opened);
  await assert.rejects(open(opened), { code: 'conflict' }, 'the same signature opens nothing again');
  const cli = await add('cli');
  await assert.rejects(open(opened, cli), { code: 'policy_blocked' });
});

test('unlock.session: two devices at once, and a lost one ends in the same moment', async (t) => {
  const { app, add, thread, proof, phone, g } = await lab(t);
  const mac = await add('mac');
  isMine({ g }, mac);
  const [a, b] = [app(), app(mac)];
  await a.open();
  await b.open();
  await a.say(thread, 'from the phone');
  assert.equal(proof(), `session:${a.id}`);
  await b.say(thread, 'from the Mac');
  assert.equal(proof(), `session:${b.id}`);
  await mac.change('POST', `/devices/${phone.id}/revoke`);
  assert.deepEqual(g.rows('SELECT device_id FROM unlock_sessions'), [{ device_id: mac.id }]);
  await assert.rejects(a.say(thread, 'from the thief'), { code: 'device_revoked' });
  await b.say(thread, 'still me');
  assert.equal(proof(), `session:${b.id}`);
  // Opened once more there: what was signed before it still arrives.
  const c = app(mac);
  await c.open();
  await b.say(thread, 'signed a moment ago');
  assert.equal(proof(), `session:${b.id}`);
});
