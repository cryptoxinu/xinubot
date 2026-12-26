import type { Json, JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { findCollection, liveRows, maySee } from '../../trackers/rows.ts';
import { type Values, isEmpty, textOf } from '../../trackers/types.ts';
import { currencyField } from '../../views/own-sources.ts';
import type { ReadyView } from '../../views/ready.ts';
import { MAYBE } from './same.ts';
import { ACCOUNTS, HOLDINGS, TRANSACTIONS } from './trackers.ts';

/**
 * The view "Money" (rule 32): what the three trackers hold and nothing else. Its rows come through the source `tracker`,
 * each with its day, and the kit adds up one currency at a time. A holding has no worth here, as no row says one.
 */
export const MONEY_VIEW = 'money';

const SHOWN: readonly string[] = [ACCOUNTS, HOLDINGS, TRANSACTIONS];
/** A view reads from eight sources: these three, and one for the sum of each currency. */
const MOST_SUMS = 5;
/** A list or a table holds so many. */
const MOST_ROWS = 200;
const NEWEST = 10;

interface Held {
  rows: Values[];
  has: (field: string) => boolean;
}
type Places = Record<string, string>;

export const moneyView: ReadyView = {
  make(r, { space, bot }) {
    const held = (slug: string): Held => heldIn(r, { space, bot, slug });
    const [accounts, holdings, payments] = [held(ACCOUNTS), held(HOLDINGS), held(TRANSACTIONS)];
    const parts = [...sums(accounts), listOf(accounts), tableOf(holdings), newest(payments)].flat();
    const first = parts.find((p) => p.source !== undefined);
    if (first === undefined)
      return {
        none: 'there is nothing of the money of the owner yet. They can say what they hold or have on an account, or send a file that their bank or broker exports',
        view: {
          title: 'Money',
          blocks: [{ type: 'text', id: 'none', text: 'No accounts, holdings or payments are here now.' }],
        },
      };
    return {
      view: {
        ...{ title: 'Money', lead: textOf(first.block['id']) },
        sources: parts.flatMap(({ source }) => (source === undefined ? [] : [source])),
        blocks: parts.map((p) => p.block),
      },
    };
  },
  touches({ type, payload }, at) {
    if (type !== 'record.changed') return false;
    const { space, collection } = payload as JsonObject;
    return space === at.space && SHOWN.includes(textOf(collection));
  },
};

interface Part {
  source?: JsonObject;
  block: JsonObject;
}

function heldIn(r: Reader, { space, bot, slug }: { space: string; bot: string; slug: string }): Held {
  const c = findCollection(r, space, slug);
  // To any other bot than those of a private tracker it is as if there were none.
  if (c === null || !maySee(r, c, bot)) return { rows: [], has: () => false };
  const fields = new Set(c.schema.fields.map((f) => f.name));
  return { rows: liveRows(r, c).map((x) => x.data), has: (f) => fields.has(f) };
}

const source = (id: string, tracker: string, query: JsonObject): JsonObject => ({
  ...{ id, name: 'tracker', query: { tracker, ...query } },
});
/** The file of a tracker is the owner's, who may have taken a field away. */
const there = ({ has }: Held, places: Places): Places =>
  Object.fromEntries(Object.entries(places).filter(([, field]) => has(field)));
const sorted = ({ has }: Held, field: string, down = false): JsonObject =>
  has(field) ? { sort: `${down ? '-' : ''}${field}` } : {};

const text = (id: string, words: string): Part => ({ block: { type: 'text', id, text: words } });
const cut = ({ rows }: Held, id: string, what: string): Part[] =>
  rows.length <= MOST_ROWS ? [] : [text(id, `These are ${MOST_ROWS} of ${rows.length} ${what}.`)];

/** One sum for each currency, that of the most accounts first. */
function sums(accounts: Held): Part[] {
  const counts = new Map<string, number>();
  for (const { balance } of accounts.rows) {
    const currency = currencyIn(balance);
    if (currency !== '') counts.set(currency, (counts.get(currency) ?? 0) + 1);
  }
  const all = [...counts].sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1)).map(([c]) => c);
  const left = all.slice(MOST_SUMS);
  return [
    ...all.slice(0, MOST_SUMS).map((currency): Part => {
      const id = `in_${currency.toLowerCase()}`;
      return {
        source: source(id, ACCOUNTS, { where: { field: currencyField('balance'), is: currency } }),
        block: {
          ...{ type: 'stat', id: `sum_${currency.toLowerCase()}` },
          label: all.length === 1 ? 'On the accounts' : `On the accounts in ${currency}`,
          value: { rule: 'sum', of: { source: id, field: 'balance' } },
        },
      };
    }),
    ...(left.length === 0 ? [] : [text('no_sum', `Not added up here: ${left.join(', ')}.`)]),
  ];
}
const currencyIn = (v: Json | undefined): string =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? textOf(v['currency']) : '';

function listOf(accounts: Held): Part[] {
  if (accounts.rows.length === 0) return [];
  const as = there(accounts, {
    ...{ title: 'institution', detail: 'name', end: 'balance', readAt: 'as_of' },
  });
  return [
    {
      source: source('accounts', ACCOUNTS, { ...sorted(accounts, 'institution'), as, limit: MOST_ROWS }),
      block: { type: 'list', id: 'account_list', title: 'Accounts', source: 'accounts', rows: [] },
    },
    ...cut(accounts, 'more_accounts', 'accounts'),
  ];
}

function tableOf(holdings: Held): Part[] {
  if (holdings.rows.length === 0) return [];
  const isSpread = new Set(holdings.rows.map((h) => textOf(h['account']))).size > 1;
  const columns = [
    { key: 'instrument', title: 'Holding' },
    { key: 'quantity', title: 'Quantity', kind: 'number' },
    ...(holdings.rows.every((h) => isEmpty(h['cost'])) ? [] : [{ key: 'cost', title: 'Cost each' }]),
    ...(isSpread ? [{ key: 'account', title: 'Account' }] : []),
  ].filter((c) => holdings.has(c.key));
  if (columns.length === 0) return [];
  const query = {
    ...sorted(holdings, 'instrument'),
    ...{ fields: columns.map((c) => c.key), as: there(holdings, { title: 'instrument', readAt: 'as_of' }) },
    limit: MOST_ROWS,
  };
  return [
    {
      source: source('holdings', HOLDINGS, query),
      block: { type: 'table', id: 'held', title: 'Holdings', source: 'holdings', columns, rows: [] },
    },
    ...cut(holdings, 'more_holdings', 'holdings'),
  ];
}

function newest(payments: Held): Part[] {
  if (payments.rows.length === 0) return [];
  const as = there(payments, { title: 'text', detail: 'account', at: 'date', end: 'amount' });
  const query = { ...sorted(payments, 'date', true), as, limit: NEWEST };
  return [
    {
      source: source('payments', TRANSACTIONS, query),
      block: { type: 'list', id: 'newest', title: 'Newest payments', source: 'payments', rows: [] },
    },
    // The source gives such a row without its amount (rule 32).
    ...(hasDoubt(payments) ? [text('twice', 'A payment without an amount may be here twice.')] : []),
  ];
}
function hasDoubt({ rows }: Held): boolean {
  const dayOf = (row: Values): string => textOf(row['date']);
  const oldest = rows.map(dayOf).sort().at(-NEWEST) ?? '';
  return rows.some((row) => dayOf(row) >= oldest && !isEmpty(row[MAYBE]));
}
