import { DAYS, type Node, allUnder, textAt, under } from './nodes.ts';

/** What an export says of one payment. Days and figures are as the file writes them. */
export interface Moved {
  day: string;
  amount: string;
  currency: string;
  text: string;
  ref: string;
}
export interface Position {
  name: string;
  symbol: string;
  units: string;
  price: string;
  worth: string;
  currency: string;
}
/** One account with what the export says of it. */
export interface Statement {
  institution: string;
  /** As in "Checking". */
  what: string;
  kind: 'bank' | 'card' | 'broker';
  number: string;
  currency: string;
  /** What lies on it, and of which day that is. */
  balance: string;
  asOf: string;
  moved: Moved[];
  positions: Position[];
  /** Lines that move no money on the account, or that the bank itself took back. */
  leftOut: number;
}

const STATEMENTS = new Set(['STMTRS', 'CCSTMTRS', 'INVSTMTRS']);
const POSITION = new Set(['INVPOS']);
const ACCOUNTS: Readonly<Record<string, string>> = {
  ...{ CHECKING: 'Checking', SAVINGS: 'Savings', MONEYMRKT: 'Money market', CREDITLINE: 'Credit line' },
  CD: 'Deposit',
};
const INCOME: Readonly<Record<string, string>> = {
  ...{ DIV: 'Dividend', INTEREST: 'Interest', CGLONG: 'Capital gain', CGSHORT: 'Capital gain' },
};
/** What an entry of a broker is, by the beginning of its name. */
const ENTRIES: readonly [begins: string, says: string][] = [
  ['BUY', 'Buy'],
  ['SELL', 'Sell'],
  ['INCOME', 'Income'],
  ['INVEXPENSE', 'Fee'],
  ['MARGININTEREST', 'Margin interest'],
  ['RETOFCAP', 'Return of capital'],
];

/** The name and the text beside it, without saying the same twice. */
function saidOf(x: Node): string {
  const name = textAt(x, 'NAME') || textAt(x, 'PAYEE', 'NAME');
  const memo = textAt(x, 'MEMO');
  const number = textAt(x, 'CHECKNUM');
  if (memo === '' || name.toLowerCase().includes(memo.toLowerCase()))
    return name || (number === '' ? '' : `Check ${number}`);
  return memo.toLowerCase().includes(name.toLowerCase()) ? memo : `${name}, ${memo}`;
}
/** `CURRENCY` says in what the amount stands. `ORIGCURRENCY` only says what it was before the bank changed it. */
const currencyOf = (x: Node, usual: string): string => textAt(under(x, 'CURRENCY'), 'CURSYM') || usual;

function payment(x: Node, currency: string): Moved {
  return {
    ...{ day: textAt(x, 'DTPOSTED'), amount: textAt(x, 'TRNAMT'), currency: currencyOf(x, currency) },
    ...{ text: saidOf(x), ref: textAt(x, 'FITID') },
  };
}
/** Without the lines that another line of the same file corrects or takes back. */
function standing(all: readonly Node[]): Node[] {
  const over = new Set(all.map((x) => textAt(x, 'CORRECTFITID')).filter((id) => id !== ''));
  return all.filter((x) => !over.has(textAt(x, 'FITID')) && textAt(x, 'CORRECTACTION') !== 'DELETE');
}

type Names = ReadonlyMap<string, { name: string; symbol: string }>;
function namesIn(root: Node): Names {
  return new Map(
    allUnder(root, new Set(['SECINFO'])).map((s) => {
      const id = textAt(s, 'SECID', 'UNIQUEID');
      const symbol = textAt(s, 'TICKER');
      return [id, { name: textAt(s, 'SECNAME') || symbol || id, symbol }];
    }),
  );
}

/** An entry of a broker that puts money on the account or takes it off. Null for every other. */
function traded(x: Node, currency: string, names: Names): Moved | null {
  const says = ENTRIES.find(([begins]) => x.name.startsWith(begins))?.[1];
  const about = under(x, 'INVTRAN');
  const amount = under(x, 'TOTAL')?.text ?? '';
  if (says === undefined || about === undefined || amount === '') return null;
  const id = under(x, 'UNIQUEID')?.text ?? '';
  const [units, name] = [under(x, 'UNITS')?.text ?? '', names.get(id)?.name ?? id];
  const what = INCOME[under(x, 'INCOMETYPE')?.text ?? ''] ?? says;
  const said = [what, units.replace(/^-/u, ''), name].filter((part) => part !== '').join(' ');
  const [day, ref] = [textAt(about, 'DTTRADE'), textAt(about, 'FITID')];
  return { day, amount, currency: currencyOf(x, currency), text: said, ref };
}
function held(x: Node, currency: string, names: Names): Position {
  const id = textAt(x, 'SECID', 'UNIQUEID');
  const units = textAt(x, 'UNITS');
  // Some brokers write a short position with its sign and some without it.
  const isShort = textAt(x, 'POSTYPE') === 'SHORT' && !units.startsWith('-');
  return {
    ...(names.get(id) ?? { name: id, symbol: '' }),
    ...{ units: isShort ? `-${units}` : units, price: textAt(x, 'UNITPRICE'), worth: textAt(x, 'MKTVAL') },
    currency: currencyOf(x, currency),
  };
}

function ofBank(x: Node, institution: string): Statement {
  const isCard = x.name === 'CCSTMTRS';
  const from = under(x, isCard ? 'CCACCTFROM' : 'BANKACCTFROM');
  const currency = textAt(x, 'CURDEF');
  const all = under(x, 'BANKTRANLIST')?.children.filter((c) => c.name === 'STMTTRN') ?? [];
  const lines = standing(all);
  return {
    ...{ institution, currency, number: textAt(from, 'ACCTID'), kind: isCard ? 'card' : 'bank' },
    what: isCard ? 'Credit card' : (ACCOUNTS[textAt(from, 'ACCTTYPE')] ?? 'Account'),
    ...{ balance: textAt(x, 'LEDGERBAL', 'BALAMT'), asOf: textAt(x, 'LEDGERBAL', 'DTASOF') },
    ...{ moved: lines.map((l) => payment(l, currency)), positions: [], leftOut: all.length - lines.length },
  };
}
function ofBroker(x: Node, institution: string, names: Names): Statement {
  const from = under(x, 'INVACCTFROM');
  const currency = textAt(x, 'CURDEF');
  // One that holds nothing is told as left out like any other that moves no money.
  const entries = under(x, 'INVTRANLIST')?.children.filter((c) => c.text === '' && !DAYS.has(c.name)) ?? [];
  const moved = entries.flatMap((e): (Moved | null)[] =>
    e.name === 'INVBANKTRAN'
      ? standing(e.children.filter((c) => c.name === 'STMTTRN')).map((l) => payment(l, currency))
      : [traded(e, currency, names)],
  );
  const lines = moved.filter((m) => m !== null);
  return {
    ...{ institution, currency, number: textAt(from, 'ACCTID'), what: 'Brokerage', kind: 'broker' },
    ...{ balance: textAt(x, 'INVBAL', 'AVAILCASH'), asOf: textAt(x, 'DTASOF'), moved: lines },
    positions: allUnder(x, POSITION).map((p) => held(p, currency, names)),
    leftOut: moved.length - lines.length,
  };
}

/** Every account of an export, in the order of the file. */
export function statementsIn(root: Node): Statement[] {
  const institution = textAt(under(root, 'FI'), 'ORG');
  const names = namesIn(root);
  return allUnder(root, STATEMENTS).map((x) =>
    x.name === 'INVSTMTRS' ? ofBroker(x, institution, names) : ofBank(x, institution),
  );
}
