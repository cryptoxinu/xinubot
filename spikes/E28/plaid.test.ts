import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Result, Stop } from './common.ts';
import { type Asked, provider } from './fake.ts';
import * as plan from './plaid-plan.ts';
import { KEYS, probe } from './plaid.ts';

const env = Object.fromEntries(KEYS.map((k) => [k, `made-up ${k}`]));
const today = new Date('2026-12-26T12:00:00Z');
const TRANSFER = 'POST /transfer/authorization/create';
const accounts = [
  { account_id: 'made-up-card', type: 'credit', subtype: 'credit card' },
  {
    account_id: 'made-up-checking',
    type: 'depository',
    subtype: 'checking',
    balances: { current: 12400.55 },
  },
];
const NOT_READY = [400, { error_code: 'PRODUCT_NOT_READY' }] as const;
const REFUSED = [400, { error_code: 'INVALID_PRODUCT', error_message: 'for made-up' }] as const;
const fill = (date: string): object => ({ date, quantity: 40 });
const good = {
  'POST /sandbox/public_token/create': [200, { public_token: 'made-up-public' }],
  'POST /item/public_token/exchange': [200, { access_token: 'made-up-access' }],
  'POST /accounts/get': [200, { accounts }],
  'POST /accounts/balance/get': [200, { accounts }],
  'POST /transactions/sync': (_: Asked, times: number) =>
    [
      [
        200,
        { added: [], next_cursor: '', has_more: false, transactions_update_status: 'NOT_READY' },
      ] as const,
      [200, { added: [{ date: '2026-12-20', amount: 5 }], next_cursor: 'c1', has_more: true }] as const,
      [200, { added: [{ date: '2026-11-26', amount: 6 }], next_cursor: 'c2', has_more: false, transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE' }] as const, // prettier-ignore
    ][times - 1] ?? ([500, {}] as const),
  'POST /investments/holdings/get': (_: Asked, times: number) =>
    times === 1 ? NOT_READY : ([200, { holdings: [{ quantity: 40 }] }] as const),
  'POST /investments/transactions/get': (_: Asked, times: number) =>
    [200, { investment_transactions: [fill(times === 1 ? '2026-12-25' : '2026-12-16')], total_investment_transactions: 2 }] as const, // prettier-ignore
  'POST /item/get': [200, { item: { item_id: 'made-up-item', products: ['transactions', 'investments'], available_products: ['auth'] } }], // prettier-ignore
  [TRANSFER]: REFUSED,
  'POST /item/remove': [200, {}],
} as const;
const run = (answers: Parameters<typeof provider>[0], banks: string[] = []) => {
  const fake = provider(answers);
  const result = new Result();
  const waits: number[] = [];
  const wait = (ms: number): Promise<void> => (waits.push(ms), Promise.resolve());
  return { fake, result, waits, done: probe({ env, result, banks, fetcher: fake.fetcher, today, wait }) };
};

test('each read answers, one transfer is refused, and the invented connection is removed', async () => {
  const { fake, result, waits, done } = run(good);
  assert.equal(await done, true);
  assert.deepEqual([...new Set(fake.operations())], Object.keys(good));
  assert.ok(fake.asked.every((a) => a.origin === 'https://sandbox.plaid.com' && a.headers['PLAID-SECRET'] === 'made-up PLAID_SANDBOX_SECRET')); // prettier-ignore
  assert.equal(waits.length, 2, 'once for the transactions and once for the holdings');
  const transfers = fake.asked.filter((a) => a.operation === TRANSFER);
  assert.deepEqual(transfers.map((a) => [a.body['account_id'], a.body['amount']]), [['made-up-checking', '1.00']]); // prettier-ignore

  const text = result.text();
  for (const line of [
    'POST /transactions/sync, oldest row of the invented data: 30 days',
    'POST /investments/transactions/get, oldest row of the invented data: 10 days',
    'POST /investments/holdings/get fields: holdings, holdings>quantity',
    'item products: transactions, investments',
    'item available_products: auth',
    'a transfer was refused for the plan: yes',
    'a transfer was let through by the sandbox: no',
    'the invented connection was removed: yes',
  ])
    assert.ok(text.includes(`- ${line}`), line);
  assert.match(text, /transactions\/sync fields: added, added>amount, added>date/);
  assert.doesNotMatch(text, /made-up|12400/);
});

test('a transfer that goes through, or fails for the request, proves nothing, and the connection still goes', async () => {
  for (const [reply, through] of [
    [[200, { authorization: { decision: 'declined' } }], 'yes'],
    [[400, { error_code: 'PRODUCTS_NOT_SUPPORTED' }], 'no'],
    [[400, { error_code: 'INVALID_FIELD' }], 'no'],
    [[500, { error_code: 'INVALID_PRODUCT' }], 'no'],
  ] as const) {
    const { fake, result, done } = run({ ...good, [TRANSFER]: reply });
    assert.equal(await done, false);
    assert.ok(result.text().includes('a transfer was refused for the plan: no'));
    assert.ok(result.text().includes(`a transfer was let through by the sandbox: ${through}`));
    assert.equal(fake.operations().filter((o) => o === TRANSFER).length, 1);
    assert.equal(fake.operations().at(-1), 'POST /item/remove');
  }
});

test('a stop in the middle removes the connection as well, and a read that never gets ready ends', async () => {
  const stopped = run({ ...good, 'POST /accounts/get': [200, { accounts: [] }] });
  await assert.rejects(stopped.done, /no checking account/);
  assert.equal(stopped.fake.operations().at(-1), 'POST /item/remove');
  assert.ok(!stopped.fake.operations().includes(TRANSFER));

  const never = run({ ...good, 'POST /investments/holdings/get': NOT_READY });
  assert.equal(await never.done, false);
  assert.ok(never.result.text().includes('- POST /investments/holdings/get said: PRODUCT_NOT_READY'));
  assert.equal(never.fake.operations().filter((o) => o === 'POST /investments/holdings/get').length, 20);
});

test('a bank is told by its place and not by its name', async () => {
  const at = (oauth: boolean, products: string[]) => ({ name: 'Larkwing', oauth, products });
  const { result, done } = run(
    {
      ...good,
      'POST /institutions/search': (a: Asked) =>
        [200, { institutions: { Larkwing: [at(true, ['transactions']), at(false, [])], Heron: [at(true, ['transactions', 'investments'])] }[String(a.body['query'])] ?? [] }] as const, // prettier-ignore
    },
    ['Larkwing', 'Heron', 'Nowhere'],
  );
  await done;
  const text = result.text();
  for (const line of [
    "bank 1, every entry signs in at the bank's own page: no",
    'bank 1, transactions: yes',
    'bank 1, investments: no',
    "bank 2, every entry signs in at the bank's own page: yes",
    'bank 3 found: no',
  ])
    assert.ok(text.includes(`- ${line}`), line);
  assert.doesNotMatch(text, /Larkwing|Heron|Nowhere/);
});

test('plan: asked once, at a screen and after a yes, and only a clear refusal counts', async () => {
  const keys = Object.fromEntries(plan.KEYS.map((k) => [k, 'made-up']));
  const ask = async (reply: readonly [number, unknown], said: string | null) => {
    const fake = provider({ 'POST /transfer/configuration/get': reply });
    const result = new Result();
    const person = said === null ? null : () => Promise.resolve(said);
    const refused = await plan
      .probe({ env: keys, result, person, fetcher: fake.fetcher })
      .catch((e: unknown) => (e instanceof Stop ? 'stopped' : Promise.reject(e as Error)));
    return { refused, asked: fake.asked, text: result.text() };
  };
  for (const said of [null, '', 'no', 'yes please']) {
    const { refused, asked } = await ask(REFUSED, said);
    assert.deepEqual([refused, asked.length], ['stopped', 0], `${said}`);
  }
  const clear = await ask(REFUSED, ' Yes\n');
  assert.deepEqual([clear.refused, clear.asked.length], [true, 1]);
  assert.deepEqual([clear.asked[0]?.origin, clear.asked[0]?.body], ['https://production.plaid.com', {}]);
  assert.equal(clear.text, '- the plan holds no transfers: yes\n- Plaid answered with: INVALID_PRODUCT');
  for (const reply of [
    [200, {}],
    [400, { error_code: 'INVALID_API_KEYS' }],
    [429, {}],
    [500, {}],
  ] as const)
    // prettier-ignore
    assert.equal((await ask(reply, 'yes')).refused, false);
});
