import { sha256Hex } from '@xinu/proto/signing';
import {
  type Decimal,
  ZERO,
  add,
  compare,
  format,
  magnitude,
  negate,
  scaled,
} from '../../documents/decimal.ts';
import { type WholeCell, type WholeTable, plainName } from '../../documents/query/whole.ts';
import { signOf } from '../../documents/totals.ts';
import { XinuError } from '../../errors.ts';
import type { ListRow } from '../../trackers/fill.ts';
import type { KeptList, ReadList } from '../../trackers/keeper.ts';
import { refuse } from '../../trackers/schema.ts';
import { type FieldDef, type Values, textOf } from '../../trackers/types.ts';
import { checked, digitsOf, folded, isDay, shown } from '../../trackers/values.ts';
import {
  type Amount,
  type Figure,
  type Mark,
  currencyIn,
  dayIn,
  dayOfText,
  figureIn,
  markOf,
  minorOf,
  textIn,
} from './cells.ts';
import headers from './headers.json' with { type: 'json' };
import { SaidWords } from './said.ts';
import { ACCOUNTS, HOLDINGS, TRANSACTIONS } from './trackers.ts';
import { only, rowMeant } from './which-row.ts';

/** What a column of an export can be called, the best name first (R-507, rule 29). A reviewed list; nothing adds to it. */
const HEADERS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = headers;
const FACTS = headers.facts;
type Fact = keyof typeof FACTS;

export const columnNames = (slug: string): string[] => Object.values(HEADERS[slug] ?? {}).flat();

/** A check that the file fails. Nothing of it is written then. */
const fails = (check: string, message: string): never => {
  throw new XinuError('invalid_argument', `nothing was written: ${message}`, { reason: 'check', check });
};
const badCell = (what: string, line: number): never =>
  fails('cell', `${what} in line ${line} of the file cannot be read in one way`);

/** Which column holds what. The bot's word comes first, then the names. */
function columnsBy(l: KeptList): { at: ReadonlyMap<string, number>; unmapped: string[] } {
  const roles = HEADERS[l.collection.slug] ?? {};
  const names = l.table.columns.map(plainName);
  const at = new Map<string, number>();
  const out = new Set<number>();
  for (const [column, role] of Object.entries(l.columns)) {
    const i = names.indexOf(plainName(column));
    if (i < 0)
      refuse('columns', `names a column that the table does not have. It has ${l.table.columns.join(', ')}`);
    if (role !== '' && !(role in roles))
      refuse('columns', `goes to ${Object.keys(roles).join(', ')}, or to "" for none`);
    if (role !== '' && at.has(role)) refuse('columns', 'puts two columns into one field');
    out.add(i);
    if (role !== '') at.set(role, i);
  }
  for (const [role, known] of Object.entries(roles)) {
    if (at.has(role)) continue;
    const own = known
      .map((n) => names.findIndex((x, i) => x === plainName(n) && !out.has(i)))
      .find((i) => i >= 0);
    if (own === undefined) continue;
    at.set(role, own);
    out.add(own);
  }
  return { at, unmapped: l.table.columns.filter((_, i) => !out.has(i)) };
}

interface Facts {
  account?: string;
  as_of?: string;
  currency?: string;
  total?: Figure;
  opening?: Figure;
  closing?: Figure & { line: number };
}
type Line = WholeTable['rows'][number];

const factOf = (label: string): Fact | undefined => {
  const name = plainName(label);
  return (Object.keys(FACTS) as Fact[]).find((k) => FACTS[k].some((n) => plainName(n) === name));
};
const AS_OF = /^(?:.{0,40}\s)?(?:as of|as at|stand|per|au|al)\s+(.{6,30})$/iu;

/** What an export says above and below its table: whose it is, of which day, and what it adds up to. */
function factsIn(lines: readonly Line[], mark: Mark | null): Facts {
  const found: Facts = {};
  const best: Partial<Record<Fact, number>> = {};
  const put = (label: string, cell: WholeCell | undefined, line: number): void => {
    const fact = factOf(label);
    if (fact === undefined || cell === undefined) return;
    // `Account name` says more than the number in the line below it.
    const rank = FACTS[fact].findIndex((n) => plainName(n) === plainName(label));
    if (rank >= (best[fact] ?? Infinity)) return;
    const [text, day, figure, currency] = [textIn(cell), dayIn(cell), figureIn(cell, mark), currencyIn(cell)];
    // The names of the columns of another table stand beside each other as a word and its value do.
    if (fact === 'account' && text !== '' && factOf(text) === undefined) found.account = text;
    else if (fact === 'as_of' && day !== null && day !== 'bad') found.as_of = day;
    else if (fact === 'currency' && currency !== undefined) found.currency = currency;
    else if ((fact === 'total' || fact === 'opening') && figure !== null && figure !== 'bad')
      found[fact] = figure;
    else if (fact === 'closing' && figure !== null && figure !== 'bad') found.closing = { ...figure, line };
    else return;
    best[fact] = rank;
  };
  for (const { line, cells } of lines) {
    const full = cells.filter((c) => textIn(c) !== '');
    full.forEach((c, i) => {
      const text = textIn(c);
      const [, label, rest] = /^([^:]{2,40}):\s*(\S.*)$/u.exec(text) ?? [];
      if (label !== undefined && rest !== undefined)
        put(label, { value: rest, shown: rest, status: 'ok' }, line);
      else put(text, full[i + 1], line);
      const day = dayOfText(AS_OF.exec(text)?.[1] ?? '');
      if (day !== null) found.as_of ??= day;
    });
  }
  return found;
}

/** Amounts by their currency. The empty one: nobody says what it counts. */
type Sums = Map<string, Decimal>;
const plus = (sums: Sums, { size, currency = '' }: Figure): void => {
  sums.set(currency, add(sums.get(currency) ?? ZERO, size));
};
/** Adds up what a file adds up itself, as it goes. */
class Sum {
  readonly all: Sums = new Map();
  #since: Sums = new Map();
  /** What was rounded in each line may differ from the sum by half of the last digit for each. */
  readonly #isRounded: boolean;
  #lines = 0;
  constructor(isRounded: boolean) {
    this.#isRounded = isRounded;
  }
  add(f: Figure): void {
    plus(this.all, f);
    plus(this.#since, f);
    this.#lines++;
  }
  /** Null: it holds several currencies, so nobody can say. */
  isRight(stated: Figure): boolean | null {
    const sums = [this.all, this.#since];
    const fits = sums.some((s) => {
      const [only] = s.values();
      const own = s.size === 1 ? only : s.get(stated.currency ?? '');
      return own !== undefined && this.#isSame(own, stated);
    });
    return fits ? true : this.all.size > 1 ? null : false;
  }
  /** Whether it is the sum of the whole file. */
  isWhole(stated: Figure): boolean {
    const [own] = this.all.values();
    return this.all.size === 1 && own !== undefined && this.#isSame(own, stated);
  }
  /** Behind a total the next part begins. */
  next(): void {
    this.#since = new Map();
  }
  #isSame(own: Decimal, { size, currency }: Figure): boolean {
    const off = magnitude(add(own, negate(size)));
    const places = digitsOf(currency ?? [...this.all.keys()].find((k) => k !== '') ?? 'EUR');
    const room = this.#isRounded ? scaled({ c: BigInt(this.#lines) * 5n, e: 0 }, places + 1) : ZERO;
    return compare(off, room) <= 0;
  }
}

const MINUS = new Set(['d', 'dr', 'debit', 's', 'soll', 'débit', 'cargo', '-']);
const PLUS = new Set(['c', 'cr', 'credit', 'h', 'haben', 'crédit', 'abono', '+']);

/** One export on its way into the rows of a tracker. */
class Import {
  readonly #l: KeptList;
  readonly #today: string;
  readonly #at: ReadonlyMap<string, number>;
  readonly #unmapped: string[];
  readonly #every: Values;
  readonly #mark: Mark | null;
  /** The one currency that the figures of the file name anywhere, also in the name of a column. */
  readonly #only: string | undefined;
  #facts: Facts = {};
  #left = 0;
  /** Why nobody can say whether the total of the file is right. */
  #unchecked = '';

  constructor(l: KeptList, today: string) {
    this.#l = l;
    this.#today = today;
    const { at, unmapped } = columnsBy(l);
    this.#at = at;
    this.#unmapped = unmapped;
    this.#every = saidOfAll(l, today);
    const figures = ['quantity', 'cost', 'value', 'balance', 'amount', 'debit', 'credit'].flatMap((role) =>
      l.table.rows.map((x) => this.#cell(x, role)),
    );
    this.#mark = markOf(figures);
    const named = new Set(
      figures.flatMap((c) => {
        const f = figureIn(c, this.#mark);
        return f === null || f === 'bad' ? [] : (f.currency ?? []);
      }),
    );
    this.#only = named.size === 1 ? [...named][0] : undefined;
  }

  read(there: readonly Values[], accounts: readonly Values[]): ReadList {
    const { slug } = this.#l.collection;
    const lines = this.#l.table.rows;
    // A line under the records that says what the file adds up to belongs to what stands around them.
    const isFact = (x: Line): boolean => {
      const [first = ''] = x.cells.map(textIn).filter((t) => t !== '');
      const facts = [first, textIn(this.#cell(x, 'text'))].map((t) => factOf(t.split(':')[0] ?? ''));
      return facts.some((f) => f === 'opening' || f === 'closing');
    };
    this.#facts = factsIn([...(this.#l.table.around ?? []), ...lines.filter(isFact)], this.#mark);
    const own = lines.filter((x) => !isFact(x));
    switch (slug) {
      case HOLDINGS:
        return this.#holdings(own, there);
      case TRANSACTIONS:
        return this.#payments(own, accounts);
      default:
        return this.#accounts(own, there);
    }
  }

  #cell(x: Line, role: string): WholeCell | undefined {
    const i = this.#at.get(role);
    return i === undefined ? undefined : x.cells[i];
  }
  #need(...roles: string[]): void {
    if (roles.some((r) => this.#at.has(r))) return;
    const { columns } = this.#l.table;
    fails(
      'columns',
      `no column is known to hold ${roles.join(' or ')}. The file has ${columns.map((c) => `"${c}"`).join(', ')}. Say in columns which one it is`,
    );
  }
  #figure(x: Line, role: string): Figure | null {
    const f = figureIn(this.#cell(x, role), this.#mark);
    if (f === 'bad') return badCell(role, x.line);
    if (f === null) return null;
    const currency = f.currency ?? this.#currency(x);
    return { size: f.size, ...(currency === undefined ? {} : { currency }) };
  }
  #currency(x: Line): string | undefined {
    const own = currencyIn(this.#cell(x, 'currency')) ?? this.#facts.currency ?? this.#only;
    const every = textOf(this.#every['currency']);
    return own ?? (every === '' ? undefined : every);
  }
  #money(f: Figure, what: string, line: number): Amount {
    if (f.currency === undefined)
      return fails(
        'currency',
        'the file does not say in which currency it counts. Ask the owner, and give what they say in every',
      );
    const minor = minorOf(f.size, f.currency);
    return minor === null ? badCell(what, line) : { minor, currency: f.currency };
  }
  /** Null: a price with more digits than its currency has. None is rounded, so there is no amount to keep. */
  #price(f: Figure, line: number): Amount | null {
    const isWhole = f.currency === undefined || minorOf(f.size, f.currency) !== null;
    return isWhole ? this.#money(f, 'the cost', line) : null;
  }
  #account(x: Line): string {
    const name = textIn(this.#cell(x, 'account')) || (this.#facts.account ?? textOf(this.#every['account']));
    return name !== ''
      ? name
      : fails(
          'account',
          'the file does not say of which account it is. Ask the owner, and give what they say in every',
        );
  }
  #day(x: Line): string {
    const own = dayIn(this.#cell(x, 'as_of'));
    if (own === 'bad') return badCell('the day', x.line);
    const day = own ?? this.#facts.as_of ?? textOf(this.#every['as_of']);
    if (day === '')
      return fails(
        'as_of',
        'the file does not say of which day it is. Ask the owner, and give what they say in every',
      );
    return day > this.#today ? fails('as_of', `line ${x.line} is of a day to come`) : day;
  }
  /** A line that says it is a total, by the word in one of its texts. */
  #isTotal(x: Line, roles: readonly string[]): boolean {
    const names = roles.map((r) => textIn(this.#cell(x, r))).filter((t) => t !== '');
    const said = names.length > 0 ? names : x.cells.map(textIn).filter((t) => t !== '');
    return said.some((t) => signOf(t)?.isSure === true && signOf(t)?.figure !== true);
  }
  #check(sum: Sum, stated: Figure, where: string): void {
    const isRight = sum.isRight(stated);
    if (isRight === false) fails('total', `${where} is not the sum of its lines`);
    if (isRight === null) this.#unchecked = 'it counts in several currencies';
  }

  #done(rows: ListRow[], also: ReadList['also'], says: string): ReadList {
    if (rows.length === 0) fails('empty', 'the file holds no line that can be a row');
    const why = this.#unchecked;
    const open = why === '' ? '' : ` Its total could not be checked, as ${why}.`;
    return { rows, leftOut: this.#left, unmapped: this.#unmapped, also, says: `${says}.${open}` };
  }
  #total(sum: Sum, stated: readonly Figure[]): string {
    const whole = stated.find((f) => sum.isWhole(f));
    const currency = whole?.currency ?? [...sum.all.keys()].find((k) => k !== '');
    const minor = whole === undefined || currency === undefined ? null : minorOf(whole.size, currency);
    return minor === null || currency === undefined
      ? ''
      : `, ${inWords({ minor, currency })} as the file says`;
  }

  #holdings(lines: readonly Line[], there: readonly Values[]): ReadList {
    this.#need('instrument');
    this.#need('quantity');
    const [value, stated]: [Sum, Figure[]] = [new Sum(true), []];
    const rows: ListRow[] = [];
    for (const x of lines) {
      const instrument = textIn(this.#cell(x, 'instrument'));
      const [quantity, cost, worth] = [
        figureIn(this.#cell(x, 'quantity'), this.#mark),
        this.#figure(x, 'cost'),
        this.#figure(x, 'value'),
      ];
      if (instrument === '' || this.#isTotal(x, ['instrument'])) {
        if (worth !== null) {
          this.#check(value, worth, `the total in line ${x.line}`);
          stated.push(worth);
          value.next();
        }
        continue;
      }
      if (worth !== null) value.add(worth);
      if (quantity === 'bad') badCell('the quantity', x.line);
      if (quantity === null || quantity === 'bad') {
        // Money that lies in the account is no holding, and counts in its total.
        this.#left++;
        continue;
      }
      const n = Number(format(quantity.size));
      const key = { account: this.#account(x), instrument };
      const price = cost === null ? null : this.#price(cost, x.line);
      rows.push({
        ...{ line: x.line, key },
        values: { quantity: n, ...(price === null ? {} : { cost: { ...price } }), as_of: this.#day(x) },
        emptied: cost !== null && price === null ? 1 : 0,
      });
    }
    const { total } = this.#facts;
    if (total !== undefined && value.all.size === 0) this.#unchecked = 'no column says what each is worth';
    else if (total !== undefined) {
      this.#check(value, total, 'the total that the file states');
      stated.push(total);
    }
    requireApart(rows, ['account', 'instrument']);
    const says = `${some(rows.length, 'holding')} from ${placesOf(rows, 'account')}${this.#total(value, stated)}`;
    return this.#done(meantBy(rows, there, ['account', 'instrument']), [], says);
  }

  #accounts(lines: readonly Line[], there: readonly Values[]): ReadList {
    this.#need('name', 'institution');
    this.#need('balance');
    const [sum, stated]: [Sum, Figure[]] = [new Sum(false), []];
    const rows: ListRow[] = [];
    const kinds = this.#l.collection.schema.fields.find((f) => f.name === 'kind');
    for (const x of lines) {
      const [institution, name] = [textIn(this.#cell(x, 'institution')), textIn(this.#cell(x, 'name'))];
      const balance = this.#figure(x, 'balance');
      if (this.#isTotal(x, ['name', 'institution']) || `${institution}${name}` === '') {
        if (balance !== null) {
          this.#check(sum, balance, `the total in line ${x.line}`);
          stated.push(balance);
          sum.next();
        }
        continue;
      }
      if (balance === null) {
        this.#left++;
        continue;
      }
      sum.add(balance);
      const kind = kindOf(kinds, textIn(this.#cell(x, 'kind')));
      rows.push({
        ...{ line: x.line, emptied: 0 },
        key: { ...(institution === '' ? {} : { institution }), ...(name === '' ? {} : { name }) },
        values: { ...kind, balance: { ...this.#money(balance, 'the balance', x.line) }, as_of: this.#day(x) },
      });
    }
    requireApart(rows, ['institution', 'name']);
    const says = `${some(rows.length, 'account')} from the file${this.#total(sum, stated)}`;
    return this.#done(meantBy(rows, there, ['institution', 'name']), [], says);
  }

  /** Paid is less than zero, however the bank writes it. Null: the line has no amount. */
  #amount(x: Line): Figure | null {
    const amount = this.#figure(x, 'amount');
    if (amount !== null) {
      const side = textIn(this.#cell(x, 'side')).toLowerCase();
      if (side === '') return amount;
      if (!MINUS.has(side) && !PLUS.has(side)) return badCell('whether it was paid or got', x.line);
      const size = magnitude(amount.size);
      return { ...amount, size: MINUS.has(side) ? negate(size) : size };
    }
    const [debit, credit] = [this.#figure(x, 'debit'), this.#figure(x, 'credit')];
    const isThere = (f: Figure | null): f is Figure => f !== null && f.size.c !== 0n;
    if (isThere(debit) && isThere(credit)) return badCell('whether it was paid or got', x.line);
    if (isThere(debit)) return { ...debit, size: negate(magnitude(debit.size)) };
    return isThere(credit) ? { ...credit, size: magnitude(credit.size) } : (credit ?? debit);
  }

  #payments(lines: readonly Line[], accounts: readonly Values[]): ReadList {
    this.#need('date');
    this.#need('amount', 'debit', 'credit');
    const sums = { amount: new Sum(false), debit: new Sum(false), credit: new Sum(false) };
    const parts = ['amount', 'debit', 'credit'] as const;
    const found: { line: number; ref: string; key: Values; values: Values }[] = [];
    for (const x of lines) {
      const day = dayIn(this.#cell(x, 'date'));
      if ((day === null || day === 'bad') && this.#isTotal(x, ['text', 'date'])) {
        for (const part of parts) {
          const stated = this.#figure(x, part);
          if (stated !== null) this.#check(sums[part], stated, `the total in line ${x.line}`);
          sums[part].next();
        }
        continue;
      }
      if (day === 'bad') badCell('the day', x.line);
      const amount = this.#amount(x);
      if (amount === null) {
        if (day !== null) this.#left++;
        continue;
      }
      if (day === null || day === 'bad') return fails('date', `line ${x.line} has an amount and no day`);
      for (const part of parts) {
        const f = this.#figure(x, part);
        if (f !== null) sums[part].add(part === 'amount' ? amount : f);
      }
      const text = textIn(this.#cell(x, 'text'));
      found.push({
        ...{ line: x.line, ref: textIn(this.#cell(x, 'ref')), key: { account: this.#account(x) } },
        values: {
          ...{ date: day, amount: { ...this.#money(amount, 'the amount', x.line) } },
          ...(text === '' ? {} : { text }),
        },
      });
    }
    const { opening, closing, total, as_of } = this.#facts;
    if (total !== undefined)
      this.#check(
        this.#at.has('amount') ? sums.amount : netOf(found),
        total,
        'the total that the file states',
      );
    if (opening !== undefined && closing !== undefined) {
      const moved: Figure = { ...closing, size: add(closing.size, negate(opening.size)) };
      this.#check(netOf(found), moved, 'the difference of the opening and the closing balance');
    }
    const rows = withRefs(found);
    const days = found.map((f) => textOf(f.values['date'])).sort();
    const span =
      days[0] === days.at(-1) ? `of ${days[0] ?? ''}` : `from ${days[0] ?? ''} to ${days.at(-1) ?? ''}`;
    const names = new Set(rows.map((r) => textOf(r.key['account'])));
    const [name] = names;
    const isDated = closing !== undefined && as_of !== undefined && as_of <= this.#today && names.size === 1;
    const currency = closing?.currency ?? this.#facts.currency ?? onlyCurrency(rows);
    const end =
      isDated && currency !== undefined
        ? this.#money({ ...closing, currency }, 'the balance', closing.line)
        : null;
    const also: ReadList['also'] =
      end === null || closing === undefined || name === undefined
        ? []
        : [
            {
              collection: ACCOUNTS,
              list: {
                leftOut: 0,
                rows: meantBy(
                  [
                    {
                      line: closing.line,
                      key: { name },
                      values: { balance: { ...end }, as_of: as_of ?? null },
                      emptied: 0,
                    },
                  ],
                  accounts,
                  ['institution', 'name'],
                ),
              },
            },
          ];
    const says = `${some(rows.length, 'payment')} of ${placesOf(rows, 'account')}, ${span}`;
    return this.#done(
      rows,
      also,
      end === null ? says : `${says}, ${inWords(end)} at the end as the file says`,
    );
  }
}

export const readExport = (
  l: KeptList,
  o: { today: string; there: readonly Values[]; accounts: readonly Values[] },
): ReadList => new Import(l, o.today).read(o.there, o.accounts);

/** What the bot says of every line stands in the words of the owner. A day may be `today` there, so code only knows that it has come. */
function saidOfAll(l: KeptList, today: string): Values {
  const words = new SaidWords(l.words);
  for (const [name, v] of Object.entries(l.every)) {
    const text = textOf(v);
    const isRight =
      name === 'account'
        ? words.names(text)
        : name === 'currency'
          ? words.currency(text) === 'named'
          : name === 'as_of'
            ? isDay(text) && text <= today
            : refuse('every', 'holds account, as_of or currency');
    if (!isRight) refuse('every', `holds only what the owner said, and that is not so for ${name}`);
  }
  return l.every;
}

const some = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
/** `31,200.00 EUR`. */
const inWords = (a: Amount): string => shown({ ...a }).replace(/\B(?=(?:\d{3})+(?!\d)(?:\.|\s))/g, ',');
const MOST_NAME = 60;
function placesOf(rows: readonly ListRow[], field: string): string {
  const names = [...new Set(rows.map((r) => textOf(r.key[field])))];
  return names.length === 1 ? (names[0] ?? '').slice(0, MOST_NAME) : `${names.length} accounts`;
}
const kindOf = (f: FieldDef | undefined, text: string): Values => {
  const got = f === undefined || text === '' ? null : checked(f, text);
  return got !== null && 'value' in got ? { kind: got.value } : {};
};

/** One name in two lines: nothing says which of them holds, and adding them up is not for us. */
function requireApart(rows: readonly ListRow[], fields: readonly string[]): void {
  const seen = new Map<string, number>();
  for (const { key, line } of rows) {
    const name = JSON.stringify(fields.map((f) => folded(textOf(key[f]))));
    const first = seen.get(name);
    if (first !== undefined) fails('twice', `lines ${first} and ${line} of the file have the same name`);
    seen.set(name, line);
  }
}

/** A row that the owner has spoken of by a part of its name gets the rest of it, and is no second row. */
function meantBy(rows: readonly ListRow[], there: readonly Values[], key: readonly string[]): ListRow[] {
  const taken = new Set<Values>();
  return rows.map((x) => {
    const meant = rowMeant(there, key, x.key, () => true);
    if (!('key' in meant) || meant.row === null || taken.has(meant.row)) return x;
    taken.add(meant.row);
    return { ...x, key: meant.key, values: { ...x.values, ...only(meant.more, key) } };
  });
}

function netOf(found: readonly { values: Values }[]): Sum {
  const sum = new Sum(false);
  for (const { values } of found) {
    const { minor, currency } = values['amount'] as unknown as Amount;
    sum.add({ size: { c: BigInt(minor), e: digitsOf(currency) }, currency });
  }
  return sum;
}
const onlyCurrency = (rows: readonly ListRow[]): string | undefined => {
  const all = new Set(rows.map((r) => (r.values['amount'] as unknown as Amount).currency));
  const [one] = all;
  return all.size === 1 ? one : undefined;
};

/**
 * The mark that tells one payment from another. The bank's own where each line has one. Else what the line says, with a
 * count for lines that say the same, so that an export of a longer time finds the payments of the shorter one.
 */
function withRefs(found: readonly { line: number; ref: string; key: Values; values: Values }[]): ListRow[] {
  const own = new Set(found.map((f) => JSON.stringify([f.key['account'], folded(f.ref)])));
  const isTold = found.every((f) => f.ref !== '') && own.size === found.length;
  const times = new Map<string, number>();
  return found.map(({ line, ref, key, values }) => {
    const what = JSON.stringify([
      key['account'],
      values['date'],
      values['amount'],
      folded(textOf(values['text'])),
    ]);
    const n = (times.get(what) ?? 0) + 1;
    times.set(what, n);
    const made = `file-${sha256Hex(`${what}\n${n}`).slice(0, 16)}`;
    return { line, key: { ...key, ref: isTold ? ref : made }, values, emptied: 0 };
  });
}
