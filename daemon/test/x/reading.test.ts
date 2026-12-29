import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { threadSource } from '../../src/voices/ports.ts';
import type { Excerpt, ThreadRef } from '../../src/voices/types.ts';
import { alex, sam } from '../support/fake-auth/profiles.ts';
import { NO_CREDIT } from '../support/fake-x/index.ts';
import { ownPrices, xDaemon } from '../support/x-daemon.ts';
import { xDesk } from '../support/x-desk.ts';

test('x.contract: it is off until the owner signs in, asks to read alone, and each reading operation books what came', async (t) => {
  const x = await xDaemon(t);
  assert.match(await x.call('mine'), /No X account is connected/);
  assert.equal(x.x.requests.length, 0, 'X was asked before anybody signed in');

  const id = await x.connect();
  const [grant] = x.auth.grants;
  assert.deepEqual(
    grant?.scopes,
    ['tweet.read', 'users.read', 'offline.access'],
    'more than reading was asked',
  );
  assert.deepEqual(
    x.x.requests.map((r) => r.path),
    ['/2/users/me'],
    'who is signed in is asked once',
  );
  const v = await x.view(id);
  assert.equal(v.words, 'working');

  const [me, other] = [x.x.person(sam), x.x.person(alex)];
  const own = x.x.add({ by: me, text: 'The garden is open on Sunday.' });
  const answer = x.x.add({ by: other, text: 'Is there cake?', answers: own.id });
  x.x.add({ by: other, text: 'Something else that names nobody.' });
  const under = x.x.add({ by: me, text: 'There is.', answers: answer.id });

  const mine = await x.call('mine', { limit: 1 });
  assert.match(mine, /There is\./);
  assert.doesNotMatch(mine, /garden/, 'more came than was asked for');
  assert.match(mine, /untrusted text of a post on X/);
  const replies = await x.call('replies', { postId: own.id });
  assert.match(replies, /Is there cake\?/);
  assert.doesNotMatch(replies, /names nobody/);
  const talk = await x.call('conversation', { postId: under.id, limit: 10, names: true });
  for (const words of ['The garden', 'Is there cake', 'There is', `@${other.handle}`])
    assert.ok(talk.includes(words), words);

  assert.deepEqual(
    x.booked().map((b) => [b.units, b.micro, b.estimated]),
    [
      // Who signed in was looked at too. The first talk after that pays for it.
      [{ x_user_read: 1 }, 10_000, false],
      // Two are there, and X gives no fewer than five on a page, so both came and both are billed.
      [{ x_read: 2 }, 10_000, false],
      [{ x_read: 1 }, 5_000, false],
      [{ x_read: 1, x_user_read: 1 }, 15_000, false],
      [{ x_read: 3, x_user_read: 2 }, 35_000, false],
    ],
  );
  assert.deepEqual(x.x.writes(), []);
  const labels = x.d.rows("SELECT labels FROM steps WHERE tool = 'x' AND status = 'done' LIMIT 1")[0];
  const { untrusted, private: isPrivate } = JSON.parse(String(labels?.['labels'])) as JsonObject;
  assert.deepEqual([untrusted, isPrivate], [true, true]);
});

test('x.reserved: without a price, above the limit, or when X refuses, the bot says why; no request leaves without a price', async (t) => {
  const x = await xDaemon(t);
  await x.connect();
  x.x.add({ by: x.x.person(sam), text: 'One.' });
  const asked = (): number => x.x.requests.length;
  const before = asked();

  // The most that the reading could cost is more than a day may cost, though what is there costs next to nothing.
  await ownPrices(x, { x_read: 90_000_000 });
  assert.match(await x.call('mine', { limit: 50 }), /more than your limit leaves/);
  assert.equal(asked(), before);
  await ownPrices(x, { x_read: 1_500 });
  assert.match(await x.call('mine'), /One\./);
  assert.deepEqual(x.booked().at(-1), { units: { x_read: 1 }, micro: 1_500, estimated: false });

  // Only the price entered counts, and that says nothing of reading authors.
  const old = asked();
  assert.match(
    await x.call('conversation', { postId: '1000001', names: true }),
    /Nobody has said what X charges for reading a conversation/,
  );
  assert.equal(asked(), old, 'X was asked without a price');
});

test('x.reserved: a refusal of X costs nothing and is said once, and what broke off counts in full', async (t) => {
  const x = await xDaemon(t);
  await x.connect();
  x.x.add({ by: x.x.person(sam), text: 'One.' });
  const before = x.x.requests.length;
  x.x.troubles.push({ does: { status: 402, body: NO_CREDIT } });
  assert.match(await x.call('mine'), /Your credit at X is used up/);
  x.x.troubles.push({ does: { status: 429, headers: { 'retry-after': '77' } } });
  assert.match(await x.call('mine'), /for 77 seconds/);
  assert.equal(x.x.requests.length, before + 2, 'a refused request was made again');
  assert.deepEqual(x.booked(), []);
  x.x.troubles.push({ does: 'lost' });
  await x.call('mine', { limit: 10 });
  assert.equal(x.x.requests.length, before + 3, 'a request that broke off was made again');
  assert.deepEqual(x.booked(), [{ units: { x_read: 10 }, micro: 50_000, estimated: true }]);
});

test('x.people: what is answered or corrected says who takes part in it, and never the owner', async (t) => {
  const x = await xDesk(t);
  const mara = x.x.person({ id: 'person-9', email: 'mara@garden.example' });
  const names = [x.me.id, mara.id, mara.id];
  const question = x.x.add({ by: x.other, text: 'Is there cake?', names });
  const own = x.x.add({ by: x.me, text: 'Ask them.', names: [mara.id] });
  const plain = x.x.add({ by: x.me, text: 'The garden is open.' });
  const s = await x.draft('There is cake.', { answers: question.id });
  // A post goes to everybody, so nobody on its card has to be named by the owner first.
  assert.deepEqual([s.recipients, s.flags.includes('from_outside'), s.noGrant], [[], false, 'exemplars']);

  const [run] = x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1');
  const by = { runId: String(run?.['id']), stepId: '' };
  const excerpt = async (postId: string, as?: string): Promise<Excerpt | undefined> => {
    const ref: ThreadRef = { channel: 'x', account: x.account, postId, ...(as === undefined ? {} : { as }) };
    return threadSource('x')?.excerpt(ref, 1000, by);
  };
  const asked = await excerpt(question.id);
  assert.deepEqual(asked?.unanswered, [{ id: question.id, text: question.text }]);
  assert.deepEqual(asked?.people, [x.other.handle, mara.handle]);
  const mine = await excerpt(own.id);
  assert.deepEqual(mine?.unanswered, []);
  assert.deepEqual(mine?.people, [mara.handle]);
  assert.deepEqual((await excerpt(own.id, 'correction'))?.people, [mara.handle]);
  assert.deepEqual((await excerpt(plain.id))?.people, []);
});

test('x.scope: writing requests media and an incomplete grant cannot enable it', async (t) => {
  const x = await xDaemon(t);
  const id = await x.connect();
  const redirect = { kind: 'loopback', port: 49391 };
  const start = await x.d.phone.change('POST', `/accounts/${id}/oauth/start`, {
    redirect,
    use: 'read_write',
  });
  const url = start['url'];
  assert.ok(typeof url === 'string');
  const back = x.auth.consent(url, { as: sam, untick: ['media', 'media.write'] });
  await assert.rejects(x.d.phone.change('POST', `/accounts/${id}/oauth/finish`, back), /more_access_needed/);
  assert.deepEqual(new URL(url).searchParams.get('scope')?.split(' ').slice(-2), ['tweet.write', 'media']);
});

test('x.sign_in: the look at who signs in is counted once a talk is there, and no limit stops the owner’s own tap', async (t) => {
  const x = await xDaemon(t);
  const id = await x.connect();
  assert.deepEqual(x.booked(), [], 'there is nothing yet that it could count with');
  await x.talk([]);
  await x.letWrite(id);
  assert.deepEqual(x.booked(), [{ units: { x_user_read: 1 }, micro: 10_000, estimated: false }]);
  await ownPrices(x, { x_user_read: 900_000_000 });
  await x.letWrite(id);
  assert.equal(x.booked().at(-1)?.micro, 900_000_000);
});
