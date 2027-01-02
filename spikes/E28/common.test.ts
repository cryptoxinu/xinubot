import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type Env, type Fetch, Result, Stop, caller, fieldNames, reach } from './common.ts';
import { provider } from './fake.ts';
import * as plan from './plaid-plan.ts';
import * as plaid from './plaid.ts';
import * as tastytrade from './tastytrade.ts';

const SCRIPTS = {
  tastytrade: {
    keys: tastytrade.KEYS,
    own: tastytrade.TEST_ADDRESSES[0],
    other: 'https://api.tastyworks.com',
    run: (env: Env, fetcher: Fetch, address?: string) =>
      tastytrade.probe({ env, result: new Result(), fetcher, ...(address === undefined ? {} : { address }) }),
  },
  plaid: {
    keys: plaid.KEYS,
    own: plaid.TEST_ADDRESSES[0],
    other: 'https://production.plaid.com',
    run: (env: Env, fetcher: Fetch, address?: string) =>
      plaid.probe({ env, result: new Result(), fetcher, ...(address === undefined ? {} : { address }) }),
  },
  'plaid-plan': {
    keys: plan.KEYS,
    own: plan.ADDRESSES[0],
    other: 'https://sandbox.plaid.com',
    run: (env: Env, fetcher: Fetch, address?: string) =>
      plan.probe({
        env,
        result: new Result(),
        person: () => Promise.resolve('yes'),
        fetcher,
        ...(address === undefined ? {} : { address }),
      }),
  },
};
const allKeys = (names: readonly string[]): Env => Object.fromEntries(names.map((n) => [n, 'made-up']));

test('key_from_env: without its keys each script stops with their names and sends nothing', async () => {
  for (const [name, script] of Object.entries(SCRIPTS)) {
    for (const missing of script.keys) {
      const { fetcher, asked } = provider({});
      const env = { ...allKeys(script.keys), [missing]: ' ' };
      await assert.rejects(
        script.run(env, fetcher),
        (e) => e instanceof Stop && e.message.includes(missing),
        name,
      );
      assert.equal(asked.length, 0, name);
    }
  }
});

test('key_from_env: run.sh asks for the keys that the scripts read, and no other', () => {
  const shell = readFileSync(join(import.meta.dirname, 'run.sh'), 'utf8');
  for (const [name, script] of Object.entries(SCRIPTS))
    assert.ok(shell.includes(`  ${name}) keys=(${script.keys.join(' ')});;`), name);
});

test('key_from_env: no file of the spike holds a key', () => {
  // A token of Plaid, a signed token, and the bare hexadecimal ids and secrets that Plaid hands out.
  const key = /access-(?:sandbox|production)-[0-9a-f]{8}|\beyJ[\w-]{10,}|\b[0-9a-f]{24,}\b/;
  for (const file of readdirSync(import.meta.dirname, { withFileTypes: true }))
    if (file.isFile())
      assert.doesNotMatch(readFileSync(join(import.meta.dirname, file.name), 'utf8'), key, file.name);
});

test('test_address_only: each script refuses every address that is not on its list', async () => {
  for (const [name, script] of Object.entries(SCRIPTS)) {
    const { own } = script;
    const others = [script.other, own.replace('https:', 'http:'), `${own}.example.com`, `${own}:8443`, `${own}/`, '']; // prettier-ignore
    for (const address of others) {
      const { fetcher, asked } = provider({});
      await assert.rejects(script.run(allKeys(script.keys), fetcher, address), Stop, `${name} at ${address}`);
      assert.equal(asked.length, 0);
    }
  }
});

test('test_address_only: only plaid-plan knows a real address, and it can ask one thing there', () => {
  assert.deepEqual([...tastytrade.TEST_ADDRESSES, ...plaid.TEST_ADDRESSES], [
    'https://api.cert.tastyworks.com',
    'https://sandbox.plaid.com',
  ]); // prettier-ignore
  assert.deepEqual([...plan.OPERATIONS], ['POST /transfer/configuration/get']);
});

test('a call off the list, or one that leads elsewhere, sends nothing, and no redirect is followed', async () => {
  const { fetcher, asked } = provider({ 'GET /a/x%2F..%2Fb': [200, {}] });
  let redirect: unknown;
  const call = caller({
    address: 'https://test.example',
    addresses: ['https://test.example'],
    operations: ['GET /a/{id}', 'GET //other.example/a'],
    headers: {},
    fetcher: (url, init) => {
      redirect = init.redirect;
      return fetcher(url, init);
    },
  });
  await assert.rejects(call('POST /a/{id}'), Stop);
  await assert.rejects(call('GET //other.example/a'), Stop);
  assert.equal(asked.length, 0);
  await call('GET /a/{id}', { in: { id: 'x/../b' } });
  assert.deepEqual([asked[0]?.origin, redirect], ['https://test.example', 'error']);
});

test('result_no_values: an account, a balance and an id fit nowhere', () => {
  const result = new Result();
  for (const name of [
    '5XX0001',
    'XX0001234',
    '12400',
    '12,400.55',
    'aB3dE5gH7jK9mN',
    'q'.repeat(40),
    'two words',
    '',
  ])
    assert.throws(() => result.names('fields', [name]), Stop, name);
  for (const days of [12_400, 31.2, -1, Number.NaN]) assert.throws(() => result.days('reach', days), Stop);
  for (const price of [12_400, 1.234, -1, Number.NaN])
    assert.throws(() => result.price('price', price), Stop);
  assert.throws(() => result.yesNo('account 40012345 answered', true), Stop);
  assert.equal(result.text(), '');
});

test('result_no_values: names, yes and no, days and a price are written', () => {
  const result = new Result();
  result.yesNo('GET /accounts/{account_number}/orders answered', true);
  result.names('fields', ['net-liquidating-value', 'balances>current', 'ma_200']);
  result.names('codes', []);
  result.days('reach', 730);
  result.price('price', 1.5);
  assert.equal(
    result.text(),
    '- GET /accounts/{account_number}/orders answered: yes\n' +
      '- fields: net-liquidating-value, balances>current, ma_200\n- codes: none\n- reach: 730 days\n' +
      '- price: $1.50 a month',
  );
});

test('the names of fields are taken from all rows, and no value with them', () => {
  const rows = [
    { id: 'x1', cost: { amount: 31 } },
    { id: 'x2', tags: ['blue'], note: null },
  ];
  assert.deepEqual(fieldNames({ rows }), ['rows', 'rows>cost', 'rows>cost>amount', 'rows>id', 'rows>note', 'rows>tags']); // prettier-ignore
});

test('the reach is the age of the oldest row', () => {
  const today = new Date('2026-12-26T12:00:00Z');
  assert.equal(reach(['2026-12-20', '2026-11-26', 'no date'], today), 30);
  assert.equal(reach([], today), null);
});
