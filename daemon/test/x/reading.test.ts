import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { X_COSTS, X_SUSPENDS } from '../../src/connectors/x/descriptor.ts';
import { alex, sam } from '../support/fake-auth/profiles.ts';
import { NO_CREDIT } from '../support/fake-x/index.ts';
import { type XDaemon, xDaemon } from '../support/x-daemon.ts';

/** One price of the owner's own, as an app sends it. */
const price = (x: XDaemon, units: JsonObject): Promise<unknown> =>
  x.d.phone.change('POST', '/prices', { entry: { kind: 'price', provider: 'x', model: 'api', units } });

test('x.contract: it is off until the owner signs in, asks to read alone, and each reading operation books what came', async (t) => {
  const x = await xDaemon(t);
  assert.match(await x.call('mine'), /No X account is connected/);
  assert.deepEqual(x.x.requests, [], 'X was asked before anybody signed in');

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
  assert.equal(v.state, 'ok');
  const said = JSON.stringify(await x.d.phone.call('GET', '/connections/directory').catch(() => ({})));
  for (const words of [X_COSTS, X_SUSPENDS])
    assert.ok(said.split(words).length <= 2, 'the owner is told the same twice');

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
      // Two are there, and X gives no fewer than five on a page, so both came and both are billed.
      [{ x_own_read: 2 }, 2_000, false],
      [{ x_own_read: 1 }, 1_000, false],
      [{ x_read: 1, x_user_read: 1 }, 15_000, false],
      [{ x_read: 3, x_user_read: 2 }, 35_000, false],
    ],
  );
  assert.deepEqual(x.x.writes(), []);
  const labels = x.d.rows("SELECT labels FROM steps WHERE tool = 'x' AND status = 'succeeded' LIMIT 1")[0];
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
  await price(x, { x_own_read: 90_000_000 });
  assert.match(await x.call('mine', { limit: 50 }), /more than your limit leaves/);
  assert.equal(asked(), before);
  await price(x, { x_own_read: 1_500 });
  assert.match(await x.call('mine'), /One\./);
  assert.deepEqual(x.booked().at(-1), { units: { x_own_read: 1 }, micro: 1_500, estimated: false });

  // Half a year after the page was read nobody believes it any more; what the owner has entered counts.
  await x.d.later(181 * 24 * 60 * 60_000);
  const old = asked();
  assert.match(
    await x.call('conversation', { postId: '1000001' }),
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
  assert.deepEqual(x.booked(), [{ units: { x_own_read: 10 }, micro: 10_000, estimated: true }]);
});
