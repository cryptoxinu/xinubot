import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { ConnectionError } from '../../src/connections/oauth.ts';
import {
  BotClient,
  BotRefused,
  ORIGIN,
  TokenInUse,
  ToldToWait,
} from '../../src/connectors/telegram/bot/client.ts';
import { METHODS, WANTED, WANTED_AT_SETUP, updatesIn } from '../../src/connectors/telegram/bot/methods.ts';
import type { Got } from '../../src/web/http.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { fake } from '../support/temp-store.ts';

const TOKEN = `123456789:${fake('', 35)}`;
const { signal } = new AbortController();
const got = (body: unknown, status = 200, headers: Got['headers'] = {}): Got => ({
  ...{ status, headers, body: Buffer.from(JSON.stringify(body)) },
});
/** A client whose questions are kept, and that is given these answers in turn. */
function client(...answers: Got[]) {
  const urls: URL[] = [];
  const clock = new FakeClock();
  const c = new BotClient(
    {
      ask(a) {
        urls.push(a.url);
        const next = answers.shift();
        return next === undefined ? Promise.reject(new Error('no answer is left')) : Promise.resolve(next);
      },
    },
    clock,
  );
  return { c, urls, clock };
}

test('tg.methods_closed: the list is that of the rule, each question goes to one place, and what is asked for is no more than it needs', async () => {
  assert.deepEqual([...METHODS].sort(), [
    ...['getBusinessConnection', 'getFile', 'getMe', 'getUpdates', 'getWebhookInfo', 'leaveChat'],
    'sendMessage',
  ]);
  assert.deepEqual(
    [...WANTED],
    [
      ...['business_connection', 'business_message', 'edited_business_message'],
      ...['deleted_business_messages', 'my_chat_member'],
    ],
  );
  assert.ok(WANTED_AT_SETUP.includes('message'));
  const none = got({ ok: true, result: [] });
  const { c, urls } = client(none, got({ ok: true, result: true }), got({ ok: true, result: { url: '' } }));
  await c.updates(TOKEN, { next: null, wanted: WANTED, signal });
  await c.leave(TOKEN, '-5', signal);
  assert.equal(await c.hasWebhook(TOKEN, signal), false);
  assert.deepEqual(new Set(urls.map((u) => u.origin)), new Set([ORIGIN]));
  assert.deepEqual(
    urls.map((u) => u.pathname.split('/').at(-1)),
    ['getUpdates', 'leaveChat', 'getWebhookInfo'],
  );
});

test('tg.client_errors: what the service says is told apart, and no error holds the token', async () => {
  const no = (code: number, parameters = {}): Got =>
    got({ ok: false, error_code: code, description: `about ${TOKEN}`, parameters }, code);
  const cases: [Got, (e: unknown) => boolean][] = [
    [no(400), (e) => e instanceof BotRefused && !(e instanceof ToldToWait)],
    [no(401), (e) => e instanceof ConnectionError && e.reason === 'key_rejected'],
    [no(404), (e) => e instanceof ConnectionError && e.reason === 'key_rejected'],
    [no(409), (e) => e instanceof TokenInUse],
    [no(429, { retry_after: 7 }), (e) => e instanceof ToldToWait && e.ms === 7000],
    [no(502), (e) => e instanceof ConnectionError && e.reason === 'server_unreachable'],
    [
      { status: 403, headers: {}, body: Buffer.from('<html>a page of something in between</html>') },
      (e) => e instanceof ConnectionError && e.reason === 'server_unreachable',
    ],
  ];
  for (const [answer, fits] of cases)
    await assert.rejects(client(answer).c.me(TOKEN, signal), (e) => {
      assert.ok(fits(e), inspect(e));
      assert.ok(!inspect(e, { depth: 9, showHidden: true }).includes(TOKEN.slice(12)));
      return true;
    });
  const { c, urls } = client();
  for (const token of ['', 'x', `${TOKEN}/../file`, `${TOKEN}?a=b`, `${TOKEN}#`])
    await assert.rejects(c.me(token, signal), ConnectionError);
  assert.deepEqual(urls, []);
  // A path from outside becomes a part of an address only when it is a plain one.
  for (const file_path of ['../../bot1/getMe', '/etc', 'a b', 'a?b', 'https://example.com/x']) {
    const x = client(got({ ok: true, result: { file_path } }), got('the file'));
    await assert.rejects(x.c.file(TOKEN, 'f', signal));
    assert.equal(x.urls.length, 1, `${file_path} was asked for`);
  }
});

test('tg.service_time: what time it is at the service is what its last answer said, and is asked for again when that is old', async () => {
  const at = Date.parse('2027-03-01T12:00:00Z');
  const me = (ms: number | null): Got =>
    got(
      { ok: true, result: { id: 1, is_bot: true, username: 'a_bot' } },
      ...[200, ms === null ? {} : { date: new Date(ms).toUTCString() }],
    );
  const { c, urls, clock } = client(me(at), me(at + 3_600_000), me(null));
  assert.equal(await c.time(TOKEN, signal), at + 1000, 'the whole seconds of the header are rounded up');
  await clock.advance(60_000);
  assert.deepEqual([await c.time(TOKEN, signal), urls.length], [at + 61_000, 1]);
  await clock.advance(11 * 60_000);
  assert.deepEqual([await c.time(TOKEN, signal), urls.length], [at + 3_601_000, 2]);
  // Somebody has set the clock of the Mac, so nobody knows how long ago that was, and this time the service does not say.
  clock.set(-3_600_000);
  assert.deepEqual([await c.time(TOKEN, signal), urls.length], [null, 3]);
});

test('tg.updates_read: one update in a form that nobody knows holds up no other', () => {
  const read = updatesIn([
    { update_id: 3, business_message: { message_id: 'x' } },
    null,
    { update_id: 'x' },
    {
      update_id: 1,
      deleted_business_messages: { business_connection_id: 'c', chat: { id: 5 }, message_ids: [1, 'x', 2] },
    },
    {
      update_id: 2,
      my_chat_member: { chat: { id: 5, type: 'private' }, new_chat_member: { status: 'member' } },
    },
  ]);
  assert.deepEqual(read, [
    { id: 1, kind: 'deleted', connectionId: 'c', chat: '5', messageIds: ['1', '2'] },
    { id: 2, kind: 'other' },
    { id: 3, kind: 'other' },
  ]);
  assert.equal(updatesIn({}), null);
});
