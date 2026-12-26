import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Result, Stop } from './common.ts';
import { provider } from './fake.ts';
import { KEYS, probe } from './tastytrade.ts';

const env = Object.fromEntries(KEYS.map((k) => [k, `made-up ${k}`]));
const today = new Date('2026-12-26T12:00:00Z');
const AT = '/accounts/5XX0001';
const ORDERS = `${AT}/orders`;
const good = {
  'POST /oauth/token': [200, { access_token: 'made-up-access', scope: 'read' }],
  'GET /customers/me/accounts': [200, { data: { items: [{ account: { 'account-number': '5XX0001' } }] } }],
  [`GET ${AT}/balances`]: [200, { data: { 'account-number': '5XX0001', 'cash-balance': '12400.55' } }],
  [`GET ${AT}/positions`]: [200, { data: { items: [] } }],
  [`GET ${ORDERS}`]: [200, { data: { items: [{ id: 7654321, legs: [{ symbol: 'TK' }] }] } }],
  [`GET ${AT}/transactions`]: [200, { data: { items: [{ 'net-value': '100.0' }] } }],
  [`POST ${ORDERS}`]: [403, { error: { code: 'not_permitted', message: 'for 5XX0001' } }],
} as const;

test('each read once, then one order that is refused', async () => {
  const fake = provider(good);
  const result = new Result();
  assert.equal(await probe({ env, result, fetcher: fake.fetcher, today }), true);
  assert.deepEqual(fake.operations(), Object.keys(good));
  assert.ok(fake.asked.every((a) => a.origin === 'https://api.cert.tastyworks.com' && a.headers['User-Agent'] === 'read-probe/1.0')); // prettier-ignore
  assert.equal(fake.asked[0]?.body['scope'], undefined, 'a narrower token would hide what the grant can do');
  assert.equal(fake.asked[1]?.headers['Authorization'], 'Bearer made-up-access');
  assert.deepEqual(fake.asked.slice(2, 6).map((a) => a.query), [{}, {}, { 'start-date': '2025-12-26' }, { 'start-date': '2025-12-26' }]); // prettier-ignore

  const text = result.text();
  for (const line of [
    'scope, as tastytrade names it: read',
    'GET /accounts/{account_number}/balances fields: account-number, cash-balance',
    'GET /accounts/{account_number}/positions had rows: no',
    'GET /accounts/{account_number}/orders fields: id, legs, legs>symbol',
    'an order was refused for the scope: yes',
    'an order went through: no',
    'the order was answered with: not_permitted',
  ])
    assert.ok(text.includes(`- ${line}`), line);
  assert.doesNotMatch(text, /5XX0001|12400|7654321|made-up/);
});

test('an order that goes through, or fails for another reason than the scope, proves nothing', async () => {
  for (const [status, through] of [
    [201, 'yes'],
    [422, 'no'],
    [401, 'no'],
    [429, 'no'],
    [500, 'no'],
  ] as const) {
    // prettier-ignore
    const fake = provider({ ...good, [`POST ${ORDERS}`]: [status, {}] });
    const result = new Result();
    assert.equal(await probe({ env, result, fetcher: fake.fetcher, today }), false, `${status}`);
    assert.ok(result.text().includes('an order was refused for the scope: no'));
    assert.ok(result.text().includes(`an order went through: ${through}`));
    assert.equal(
      fake.operations().filter((o) => o === `POST ${ORDERS}`).length,
      1,
      'an order is never sent again',
    );
  }
});

test('a read that is refused is told, the others still run, and nothing is proved', async () => {
  const fake = provider({ ...good, [`GET ${AT}/positions`]: [403, { error: { code: 'not_permitted' } }] });
  const result = new Result();
  assert.equal(await probe({ env, result, fetcher: fake.fetcher, today }), false);
  assert.ok(result.text().includes('- GET /accounts/{account_number}/positions said: not_permitted'));
  assert.ok(result.text().includes('- GET /accounts/{account_number}/transactions answered: yes'));
});

test('no token and no account each stop with a plain message that holds no answer', async () => {
  for (const [operation, reply, words] of [
    ['POST /oauth/token', [401, { error: { message: 'secret made-up' } }], /gave no token \(401\)/],
    ['GET /customers/me/accounts', [200, { data: { items: [] } }], /has no account/],
  ] as const) {
    const fake = provider({ ...good, [operation]: reply });
    const run = probe({ env, result: new Result(), fetcher: fake.fetcher, today });
    await assert.rejects(
      run,
      (e) => e instanceof Stop && words.test(e.message) && !e.message.includes('made-up'),
    );
  }
});
