// Spike E28, R-615 (3): does the owner's plan at Plaid hold transfers? One call that only reads, names no account and moves
// nothing, at Plaid's real address with the key of the plan. Only the owner starts it, and answers a question first.
import { createInterface } from 'node:readline/promises';
import { type Env, type Fetch, type Result, Stop, caller, keysFrom, main } from './common.ts';
import { codeOf, refusedForThePlan } from './plaid.ts';

/** The one place where a script of this spike asks a real address, and the one thing it can ask there. */
export const ADDRESSES = ['https://production.plaid.com'] as const;
export const OPERATIONS = ['POST /transfer/configuration/get'] as const;
export const KEYS = ['PLAID_CLIENT_ID', 'PLAID_PRODUCTION_SECRET'] as const;

export const QUESTION =
  'This asks Plaid once, with your own key, whether your plan holds transfers. It names no account and moves nothing.\n' +
  'Type yes to ask: ';

/** True when Plaid refused clearly. Every other answer, also none, means that the connection stays closed. */
export async function probe(o: {
  env: Env;
  result: Result;
  /** Puts the question to the person at the screen. Null when nobody sits there. */
  person: ((question: string) => Promise<string>) | null;
  fetcher?: Fetch;
  address?: string;
}): Promise<boolean> {
  const keys = keysFrom(o.env, KEYS);
  const call = caller({
    address: o.address ?? ADDRESSES[0],
    addresses: ADDRESSES,
    operations: OPERATIONS,
    headers: { 'PLAID-CLIENT-ID': keys.PLAID_CLIENT_ID, 'PLAID-SECRET': keys.PLAID_PRODUCTION_SECRET },
    fetcher: o.fetcher ?? fetch,
  });
  if (o.person === null) throw new Stop('Only the owner starts this, at a screen. Nothing was sent.');
  if ((await o.person(QUESTION)).trim().toLowerCase() !== 'yes') throw new Stop('Nothing was sent.');
  const answer = await call(OPERATIONS[0]);
  const refused = refusedForThePlan(answer);
  o.result.yesNo('the plan holds no transfers', refused);
  if (!answer.ok)
    o.result.names(
      'Plaid answered with',
      [codeOf(answer)].filter((c) => c !== ''),
    );
  return refused;
}

async function atTheScreen(question: string): Promise<string> {
  const lines = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await lines.question(question);
  } finally {
    lines.close();
  }
}

if (import.meta.main)
  await main((result) =>
    probe({ env: process.env, result, person: process.stdin.isTTY ? atTheScreen : null }),
  );
