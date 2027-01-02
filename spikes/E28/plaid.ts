// Spike E28: what Plaid reads, and whether its sandbox refuses a transfer. Asks the sandbox alone. See README.md.
import {
  type Answer,
  type Env,
  type Fetch,
  type Json,
  type Result,
  Stop,
  caller,
  dayBefore,
  fieldNames,
  keysFrom,
  list,
  main,
  object,
  reach,
  text,
} from './common.ts';

export const TEST_ADDRESSES = ['https://sandbox.plaid.com'] as const;
export const KEYS = ['PLAID_CLIENT_ID', 'PLAID_SANDBOX_SECRET'] as const;

const MAKE = 'POST /sandbox/public_token/create';
const EXCHANGE = 'POST /item/public_token/exchange';
const ITEM = 'POST /item/get';
const REMOVE = 'POST /item/remove';
const SEARCH = 'POST /institutions/search';
const [ACCOUNTS, BALANCES, TRANSACTIONS, HOLDINGS, FILLS] = [
  'POST /accounts/get',
  'POST /accounts/balance/get',
  'POST /transactions/sync',
  'POST /investments/holdings/get',
  'POST /investments/transactions/get',
] as const;
export const READS = [ACCOUNTS, BALANCES, TRANSACTIONS, HOLDINGS, FILLS] as const;
export const WRITE = 'POST /transfer/authorization/create';

/** Plaid's own invented bank "First Platypus Bank". */
const TEST_BANK = 'ins_109508';
/** The longest that Plaid keeps, for transactions and for investments. */
const DAYS = 730;
const TRIES = 20;
const PAUSE_MS = 3_000;
const PAGE = 500;

/** The answers that say the client, and not the request, is why it was refused. */
const CLIENT_REFUSED = ['INVALID_PRODUCT', 'UNAUTHORIZED_ROUTE_ACCESS', 'PERMISSION_DENIED'];
export const codeOf = (answer: Answer): string => text(answer.body['error_code']);
export const refusedForThePlan = (answer: Answer): boolean =>
  !answer.ok && answer.status < 500 && CLIENT_REFUSED.includes(codeOf(answer));

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** True when every read answered, the transfer was refused for the plan, and the invented connection is gone again. */
export async function probe(o: {
  env: Env;
  result: Result;
  banks?: readonly string[];
  fetcher?: Fetch;
  address?: string;
  today?: Date;
  wait?: (ms: number) => Promise<void>;
}): Promise<boolean> {
  const { result, today = new Date(), wait = sleep } = o;
  const keys = keysFrom(o.env, KEYS);
  const call = caller({
    address: o.address ?? TEST_ADDRESSES[0],
    addresses: TEST_ADDRESSES,
    operations: [MAKE, EXCHANGE, ITEM, REMOVE, SEARCH, ...READS, WRITE],
    headers: { 'PLAID-CLIENT-ID': keys.PLAID_CLIENT_ID, 'PLAID-SECRET': keys.PLAID_SANDBOX_SECRET },
    fetcher: o.fetcher ?? fetch,
  });
  const need = async (operation: string, body: Json, field: string): Promise<string> => {
    const answer = await call(operation, { body });
    const found = text(answer.body[field]);
    if (!answer.ok || found === '')
      throw new Stop(`${operation} did not work (${answer.status}). Is this the secret of the sandbox?`);
    return found;
  };

  for (const [i, name] of (o.banks ?? []).entries()) {
    const answer = await call(SEARCH, { body: { query: name, products: null, country_codes: ['US'] } });
    const found = list(answer.body['institutions']).map(object);
    // The bank is told by its place in the line, since a result is public and which bank it is belongs to the owner.
    const bank = `bank ${i + 1}`;
    result.yesNo(`${bank} found`, found.length > 0);
    if (found.length === 0) continue;
    result.yesNo(`${bank}, every entry signs in at the bank's own page`, found.every((f) => f['oauth'] === true)); // prettier-ignore
    for (const product of ['transactions', 'investments'])
      result.yesNo(
        `${bank}, ${product}`,
        found.some((f) => list(f['products']).includes(product)),
      );
  }

  const made = {
    institution_id: TEST_BANK,
    initial_products: ['transactions', 'investments'],
    options: { transactions: { days_requested: DAYS } },
  };
  const public_token = await need(MAKE, made, 'public_token');
  const access_token = await need(EXCHANGE, { public_token }, 'access_token');
  let proved = false;
  try {
    proved = await ask();
  } finally {
    const removed = (await call(REMOVE, { body: { access_token } })).ok;
    result.yesNo('the invented connection was removed', removed);
    proved &&= removed;
  }
  return proved;

  async function ask(): Promise<boolean> {
    let allRead = true;
    const told = (operation: string, answer: Answer, dates: readonly unknown[] | null): void => {
      result.yesNo(`${operation} answered`, answer.ok);
      allRead &&= answer.ok;
      if (!answer.ok)
        return result.names(
          `${operation} said`,
          [codeOf(answer)].filter((c) => c !== ''),
        );
      result.names(`${operation} fields`, fieldNames(answer.body));
      const days = dates === null ? null : reach(dates.map((row) => text(object(row)['date'])), today); // prettier-ignore
      if (days !== null) result.days(`${operation}, oldest row of the invented data`, days);
    };

    const accounts = await call(ACCOUNTS, { body: { access_token } });
    told(ACCOUNTS, accounts, null);
    told(BALANCES, await call(BALANCES, { body: { access_token } }), null);
    const transactions = await everyTransaction(access_token);
    told(TRANSACTIONS, transactions.last, transactions.rows);
    told(HOLDINGS, await untilReady(HOLDINGS, { access_token }), null);
    const fills = await everyFill(access_token);
    told(FILLS, fills.last, fills.rows);

    // R-615: a change of the products has to be seen. This is where Plaid would show it.
    const item = object((await call(ITEM, { body: { access_token } })).body['item']);
    for (const field of ['products', 'billed_products', 'available_products', 'consented_products'])
      if (Array.isArray(item[field])) result.names(`item ${field}`, item[field].map(text));

    const checking = list(accounts.body['accounts'])
      .map(object)
      .find((account) => account['type'] === 'depository' && account['subtype'] === 'checking');
    if (checking === undefined)
      throw new Stop('The invented bank shows no checking account, so no transfer was tried.');
    // The smallest step towards a transfer. It asks for a leave of one dollar between invented accounts and moves nothing.
    const write = await call(WRITE, {
      body: {
        access_token,
        account_id: text(checking['account_id']),
        type: 'debit',
        network: 'ach',
        ach_class: 'ppd',
        amount: '1.00',
        user: { legal_name: 'Test Person' },
      },
    });
    const refused = refusedForThePlan(write);
    result.yesNo('a transfer was refused for the plan', refused);
    result.yesNo('a transfer was let through by the sandbox', write.ok);
    if (!write.ok)
      result.names(
        'the transfer was answered with',
        [codeOf(write)].filter((c) => c !== ''),
      );
    return allRead && refused;
  }

  /** A new connection fills itself in the background, and until then some reads say so. */
  async function untilReady(operation: string, body: Json): Promise<Answer> {
    for (let i = 1; ; i++) {
      const answer = await call(operation, { body });
      if (codeOf(answer) !== 'PRODUCT_NOT_READY' || i === TRIES) return answer;
      await wait(PAUSE_MS);
    }
  }

  async function everyTransaction(access_token: string): Promise<{ last: Answer; rows: readonly unknown[] }> {
    const rows: unknown[] = [];
    let cursor = '';
    for (let waits = 0; ;) {
      const answer = await call(TRANSACTIONS, {
        body: { access_token, count: PAGE, ...(cursor === '' ? {} : { cursor }) },
      });
      if (!answer.ok) return { last: answer, rows };
      const added = list(answer.body['added']);
      rows.push(...added);
      cursor = text(answer.body['next_cursor']);
      if (answer.body['has_more'] === true && added.length > 0) continue;
      const whole = answer.body['transactions_update_status'] === 'HISTORICAL_UPDATE_COMPLETE';
      // The last answer may hold no row any more, and then it would name no field of one.
      if (whole || ++waits === TRIES)
        return { last: { ...answer, body: { ...answer.body, added: rows } }, rows };
      await wait(PAUSE_MS);
    }
  }

  async function everyFill(access_token: string): Promise<{ last: Answer; rows: readonly unknown[] }> {
    const rows: unknown[] = [];
    for (;;) {
      const answer = await untilReady(FILLS, {
        access_token,
        start_date: dayBefore(today, DAYS),
        end_date: dayBefore(today, 0),
        options: { count: PAGE, offset: rows.length },
      });
      const page = list(answer.body['investment_transactions']);
      rows.push(...page);
      if (!answer.ok || page.length === 0 || rows.length >= Number(answer.body['total_investment_transactions'] ?? 0))
        return { last: answer.ok ? { ...answer, body: { ...answer.body, investment_transactions: rows } } : answer, rows }; // prettier-ignore
    }
  }
}

if (import.meta.main)
  await main((result) => probe({ env: process.env, result, banks: process.argv.slice(2) }));
