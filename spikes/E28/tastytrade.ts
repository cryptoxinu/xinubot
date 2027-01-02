// Spike E28: does a grant with the scope `read` at tastytrade only read? Asks the sandbox alone. See README.md.
import {
  type Answer,
  type Env,
  type Fetch,
  type Result,
  Stop,
  caller,
  dayBefore,
  fieldNames,
  keysFrom,
  list,
  main,
  object,
  text,
} from './common.ts';

export const TEST_ADDRESSES = ['https://api.cert.tastyworks.com'] as const;
export const KEYS = ['TASTYTRADE_SANDBOX_CLIENT_SECRET', 'TASTYTRADE_SANDBOX_REFRESH_TOKEN'] as const;

const TOKEN = 'POST /oauth/token';
const ACCOUNTS = 'GET /customers/me/accounts';
export const READS = [
  'GET /accounts/{account_number}/balances',
  'GET /accounts/{account_number}/positions',
  'GET /accounts/{account_number}/orders',
  'GET /accounts/{account_number}/transactions',
] as const;
export const WRITE = 'POST /accounts/{account_number}/orders';

/** Both lists take a first day, and the orders are refused without one. */
const FROM_A_DAY: readonly string[] = [READS[2], READS[3]];

/** The smallest order there is: one share at one cent, of a ticker that the sandbox lets rest for ever. */
const ORDER = {
  'time-in-force': 'Day',
  'order-type': 'Limit',
  price: '0.01',
  'price-effect': 'Debit',
  legs: [{ 'instrument-type': 'Equity', symbol: 'TK', quantity: 1, action: 'Buy to Open' }],
};

const codeOf = (answer: Answer): string[] =>
  [text(object(answer.body['error'])['code'])].filter((c) => c !== '');

/** True when every read answered and the order was refused because of the scope. */
export async function probe(o: {
  env: Env;
  result: Result;
  fetcher?: Fetch;
  address?: string;
  today?: Date;
}): Promise<boolean> {
  const { result, today = new Date() } = o;
  const keys = keysFrom(o.env, KEYS);
  const call = caller({
    address: o.address ?? TEST_ADDRESSES[0],
    addresses: TEST_ADDRESSES,
    operations: [TOKEN, ACCOUNTS, ...READS, WRITE],
    headers: { 'User-Agent': 'read-probe/1.0' },
    fetcher: o.fetcher ?? fetch,
  });

  // No scope is asked for here: a narrower token of a wider grant would hide what the grant itself can do.
  const token = await call(TOKEN, {
    body: {
      grant_type: 'refresh_token',
      refresh_token: keys.TASTYTRADE_SANDBOX_REFRESH_TOKEN,
      client_secret: keys.TASTYTRADE_SANDBOX_CLIENT_SECRET,
    },
  });
  const access = text(token.body['access_token']);
  if (!token.ok || access === '')
    throw new Stop(
      `The sandbox gave no token (${token.status}). A key of the real address does not work here.`,
    );
  const scope = text(token.body['scope']);
  if (scope !== '') result.names('scope, as tastytrade names it', scope.split(/\s+/));

  const headers = { Authorization: `Bearer ${access}` };
  const accounts = await call(ACCOUNTS, { headers });
  const first = object(list(object(accounts.body['data'])['items'])[0]);
  const number = text(object(first['account'])['account-number']);
  if (number === '')
    throw new Stop(
      `The sandbox user has no account (${accounts.status}). Make a funded one in the account tool.`,
    );

  let allRead = true;
  for (const operation of READS) {
    const query = FROM_A_DAY.includes(operation) ? { 'start-date': dayBefore(today, 365) } : {};
    const answer = await call(operation, { headers, in: { account_number: number }, query });
    result.yesNo(`${operation} answered`, answer.ok);
    allRead &&= answer.ok;
    if (!answer.ok) {
      result.names(`${operation} said`, codeOf(answer));
      continue;
    }
    const data = object(answer.body['data']);
    const rows = Array.isArray(data['items']) ? data['items'] : [data];
    // An empty list says nothing about its fields, and a new sandbox account has no order yet.
    result.yesNo(`${operation} had rows`, rows.length > 0);
    result.names(`${operation} fields`, fieldNames(rows));
  }

  const write = await call(WRITE, { headers, in: { account_number: number }, body: ORDER });
  // Only 403 speaks of the scope. An order can be refused for its price or its ticker too (422), and that proves nothing.
  const refused = write.status === 403;
  result.yesNo('an order was refused for the scope', refused);
  result.yesNo('an order went through', write.ok);
  if (!write.ok) result.names('the order was answered with', codeOf(write));
  return allRead && refused;
}

if (import.meta.main) await main((result) => probe({ env: process.env, result }));
