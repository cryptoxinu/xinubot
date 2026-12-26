import { sha256Hex } from '@xinu/proto/signing';
import { type Decimal, add, magnitude, negate } from '../../documents/decimal.ts';
import { type WholeCell, plainName } from '../../documents/query/whole.ts';
import { signOf } from '../../documents/totals.ts';
import type { ListRow } from '../../trackers/fill.ts';
import type { KeptList, ReadList } from '../../trackers/keeper.ts';
import { refuse } from '../../trackers/schema.ts';
import { type FieldDef, type Values, isEmpty, textOf } from '../../trackers/types.ts';
import { checked, digitsOf, folded, isDay, sameKey, shown } from '../../trackers/values.ts';
import {
  type Amount,
  type Figure,
  type Mark,
  type Order,
  currencyIn,
  figureIn,
  markOf,
  minorOf,
  textIn,
} from './cells.ts';
import { badCell, fails } from './checks.ts';
import { FileDays, keptAs, orderKept } from './dates.ts';
import { type Facts, type Line, factOf, factsIn } from './facts.ts';
import headers from './headers.json' with { type: 'json' };
import { type HeldLine, heldIn, lotsNow } from './lots.ts';
import { SaidWords } from './said.ts';
import { asJoined } from './same.ts';
import { Sum } from './sums.ts';
import { ACCOUNTS, HOLDINGS, LOTS, TRANSACTIONS } from './trackers.ts';
import { only, rowMeant } from './which-row.ts';

/** What a column of an export can be called, the best name first (R-507, rule 29). A reviewed list; nothing adds to it. */
const HEADERS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = headers;

export const columnNames = (slug: string): string[] => Object.values(HEADERS[slug] ?? {}).flat();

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

const MINUS = new Set(['d', 'dr', 'debit', 's', 'soll', 'débit', 'cargo', '-']);
const PLUS = new Set(['c', 'cr', 'credit', 'h', 'haben', 'crédit', 'abono', '+']);

/** What stands in the place of a day in the line for several lots. */
const SEVERAL = /^(?:various|multiple|several|mixed|n\/a|verschiedene|mehrere|divers|varios)$/iu;
/** The roles whose cells are days. */
const DAYS = ['date', 'as_of', 'bought'];

/** What is known before the file is read. */
interface Known {
  /** The rows of the tracker that the file goes into. */
  there: readonly Values[];
  accounts: readonly Values[];
  lots: readonly Values[];
}
export interface ImportParts extends Known {
  today: string;
  /** The zone of the owner. */
  zone: string;
  /** The tracker of accounts has the field for how a bank writes a day. */
  keepsDays: boolean;
}

/** One export on its way into the rows of a tracker. */
class Import {
  readonly #l: KeptList;
  readonly #o: ImportParts;
  readonly #today: string;
  readonly #at: ReadonlyMap<string, number>;
  readonly #unmapped: string[];
  readonly #every: Values;
  readonly #mark: Mark | null;
  /** The one currency that the figures of the file name anywhere, also in the name of a column. */
  readonly #only: string | undefined;
  /** All that its figures name. */
  readonly #named: ReadonlySet<string>;
  #facts: Facts = {};
  #days: FileDays;
  /** The day that the file says it is of. */
  #asOf: string | null = null;
  #left = 0;
  /** Why nobody can say whether the total of the file is right. */
  #unchecked = '';

  constructor(l: KeptList, o: ImportParts) {
    const { today } = o;
    this.#l = l;
    this.#o = o;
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
    this.#named = named;
    this.#days = this.#daysOf();
  }

  /** How the days of this file are read. Whatever is a day anywhere in it helps to find out. */
  #daysOf(): FileDays {
    const { rows, columns } = this.#l.table;
    const own = new Set(DAYS.flatMap((role) => this.#at.get(role) ?? []));
    const isDay = ({ value, shown: text }: WholeCell, i: number): boolean =>
      own.has(i) || (typeof value === 'object' && value !== null && 'date' in value && text.includes('/'));
    const { account = textOf(this.#every['account']), day, currency } = this.#facts;
    const role = this.#l.collection.slug === ACCOUNTS ? 'name' : 'account';
    const names = new Set(rows.map((x) => textIn(this.#cell(x, role)) || account).filter((n) => n !== ''));
    const currencies = [...rows.map((x) => currencyIn(this.#cell(x, 'currency'))), currency, ...this.#named];
    return new FileDays({
      texts: [
        ...rows.flatMap((x) => x.cells.filter(isDay).map((c) => c.shown)),
        ...(day === undefined ? [] : [typeof day === 'string' ? day : textIn(day)]),
      ],
      today: this.#today,
      kept: keptFor(names, this.#o.accounts),
      place: {
        zone: this.#o.zone,
        columns: columns.map(plainName),
        currencies: new Set([
          ...currencies.flatMap((c) => c ?? []),
          ...(this.#every['currency'] === undefined ? [] : [textOf(this.#every['currency'])]),
        ]),
      },
      account: names.size === 1 ? ([...names][0] ?? '').slice(0, MOST_NAME) : '',
      answered: this.#l.answered,
    });
  }

  read(): ReadList {
    const { slug } = this.#l.collection;
    const known = this.#o;
    const lines = this.#l.table.rows;
    // A line under the records that says what the file adds up to belongs to what stands around them.
    const isFact = (x: Line): boolean => {
      const [first = ''] = x.cells.map(textIn).filter((t) => t !== '');
      const facts = [first, textIn(this.#cell(x, 'text'))].map((t) => factOf(t.split(':')[0] ?? ''));
      return facts.some((f) => f === 'opening' || f === 'closing');
    };
    this.#facts = factsIn([...(this.#l.table.around ?? []), ...lines.filter(isFact)], this.#mark);
    this.#days = this.#daysOf();
    const { day } = this.#facts;
    const asOf = day === undefined ? null : typeof day === 'string' ? this.#days.of(day) : this.#days.in(day);
    this.#asOf = asOf === 'bad' ? null : asOf;
    const own = lines.filter((x) => !isFact(x));
    switch (slug) {
      case HOLDINGS:
        return this.#holdings(own, known);
      case TRANSACTIONS:
        return this.#payments(own, known);
      default:
        return this.#accounts(own, known.there);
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
    const own = this.#days.in(this.#cell(x, 'as_of'));
    if (own === 'bad') return badCell('the day', x.line);
    const day = own ?? this.#asOf ?? textOf(this.#every['as_of']);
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
    return {
      ...{ rows, leftOut: this.#left, unmapped: this.#unmapped, also },
      says: `${says}.${open}${this.#days.says}`,
    };
  }
  #total(sum: Sum, stated: readonly Figure[]): string {
    const whole = stated.find((f) => sum.isWhole(f));
    const currency = whole?.currency ?? [...sum.all.keys()].find((k) => k !== '');
    const minor = whole === undefined || currency === undefined ? null : minorOf(whole.size, currency);
    return minor === null || currency === undefined
      ? ''
      : `, ${inWords({ minor, currency })} as the file says`;
  }

  /** The day on which a lot was bought. A line for all of the lots has none, or says that there are several. */
  #bought(x: Line): string | null {
    const cell = this.#cell(x, 'bought');
    if (SEVERAL.test(textIn(cell))) return null;
    const day = this.#days.in(cell);
    return day === 'bad' ? badCell('the day it was bought', x.line) : day;
  }
  #held(x: Line, instrument: string, quantity: Decimal): HeldLine {
    const cost = this.#figure(x, 'cost');
    const price = cost === null ? null : this.#price(cost, x.line);
    return {
      ...{ line: x.line, account: this.#account(x), instrument, quantity, cost: price },
      ...{ worth: this.#figure(x, 'value'), emptied: cost !== null && price === null ? 1 : 0 },
      ...{ bought: this.#bought(x), lot: textIn(this.#cell(x, 'lot')), as_of: this.#day(x) },
    };
  }

  #holdings(lines: readonly Line[], known: Known): ReadList {
    this.#need('instrument');
    this.#need('quantity');
    const [value, stated]: [Sum, Figure[]] = [new Sum(true), []];
    const found: { x: Line; one: HeldLine | 'total' | null }[] = lines.map((x) => {
      const instrument = textIn(this.#cell(x, 'instrument'));
      if (instrument === '' || this.#isTotal(x, ['instrument'])) return { x, one: 'total' };
      const quantity = figureIn(this.#cell(x, 'quantity'), this.#mark);
      if (quantity === 'bad') return badCell('the quantity', x.line);
      return { x, one: quantity === null ? null : this.#held(x, instrument, quantity.size) };
    });
    const { held, uncounted, alike } = heldIn(
      found.flatMap(({ one }) => (one === null || one === 'total' ? [] : [one])),
    );
    for (const { x, one } of found) {
      const worth = this.#figure(x, 'value');
      if (one === 'total') {
        if (worth === null) continue;
        this.#check(value, worth, `the total in line ${x.line}`);
        stated.push(worth);
        value.next();
        continue;
      }
      // Money that lies in the account is no holding, and counts in its total.
      if (one === null) this.#left++;
      if (worth !== null && (one === null || !uncounted.has(one))) value.add(worth);
    }
    const { total } = this.#facts;
    if (total !== undefined && value.all.size === 0) this.#unchecked = 'no column says what each is worth';
    else if (total !== undefined) {
      this.#check(value, total, 'the total that the file states');
      stated.push(total);
    }
    const isProved = this.#unchecked === '' && stated.some((f) => value.isWhole(f));
    if (alike !== null && !isProved)
      fails(
        'twice',
        `lines ${alike[0].line} and ${alike[1].line} of the file say the same, and no total of the file tells whether both count`,
      );
    const rows = held.map((h) => h.row);
    const lots = lotsNow(held, { holdings: known.there, lots: known.lots });
    const split = held.reduce((n, h) => n + h.lots.length, 0);
    const also: ReadList['also'] =
      lots.rows.length + lots.gone.length === 0
        ? []
        : [{ collection: LOTS, list: { rows: lots.rows, leftOut: 0 }, gone: lots.gone }];
    const says = `${some(rows.length, 'holding')} from ${placesOf(rows, 'account')}${split === 0 ? '' : `, with ${some(split, 'lot')}`}${this.#total(value, stated)}`;
    return this.#done(
      meantBy(rows, known.there, ['account', 'instrument']),
      [...also, ...this.#keepsDays(rows, known.accounts)],
      says,
    );
  }

  /** How this bank writes a day is kept with its accounts, so that nobody is asked twice. */
  #keepsDays(rows: readonly ListRow[], accounts: readonly Values[]): ReadList['also'] {
    const names = [...new Set(rows.map((r) => textOf(r.key['account'])))].filter((n) => n !== '');
    const dates = this.#dates();
    if (Object.keys(dates).length === 0 || names.length === 0) return [];
    const own = names.map((name): ListRow => ({ line: 1, key: { name }, values: dates, emptied: 0 }));
    return [
      { collection: ACCOUNTS, list: { leftOut: 0, rows: meantBy(own, accounts, ['institution', 'name']) } },
    ];
  }
  #dates(): Values {
    const { news } = this.#days;
    return news === null || !this.#o.keepsDays ? {} : { dates: keptAs(news) };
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
    const dates = this.#dates();
    const own = rows.map((x) => ({ ...x, values: { ...x.values, ...dates } }));
    return this.#done(meantBy(own, there, ['institution', 'name']), [], says);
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

  #payments(lines: readonly Line[], { there, accounts }: Known): ReadList {
    this.#need('date');
    this.#need('amount', 'debit', 'credit');
    const sums = { amount: new Sum(false), debit: new Sum(false), credit: new Sum(false) };
    const parts = ['amount', 'debit', 'credit'] as const;
    const found: { line: number; ref: string; key: Values; values: Values }[] = [];
    for (const x of lines) {
      const day = this.#days.in(this.#cell(x, 'date'));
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
    const { opening, closing, total } = this.#facts;
    const as_of = this.#asOf;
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
    const isDated = closing !== undefined && as_of !== null && as_of <= this.#today && names.size === 1;
    const currency = closing?.currency ?? this.#facts.currency ?? onlyCurrency(rows);
    const end =
      isDated && currency !== undefined
        ? this.#money({ ...closing, currency }, 'the balance', closing.line)
        : null;
    const also: ReadList['also'] =
      end === null || closing === undefined || name === undefined
        ? this.#keepsDays(rows, accounts)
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
                      values: { balance: { ...end }, as_of, ...this.#dates() },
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
      rows.map((x) => asJoined(x, there)),
      also,
      end === null ? says : `${says}, ${inWords(end)} at the end as the file says`,
    );
  }
}

export const readExport = (l: KeptList, o: ImportParts): ReadList => new Import(l, o).read();

/** What the owner once said, or a file once showed, of how the bank of these accounts writes a day. */
function keptFor(names: ReadonlySet<string>, accounts: readonly Values[]): Order | null {
  const own = accounts.filter((a) => [...names].some((n) => sameKey(n, a['name'])));
  const banks = own.map((a) => a['institution']).filter((b) => !isEmpty(b));
  const ofBank = accounts.filter((a) => own.includes(a) || banks.some((b) => sameKey(b, a['institution'])));
  const said = new Set(ofBank.flatMap((a) => orderKept(textOf(a['dates'])) ?? []));
  const [one = null] = said;
  return said.size === 1 ? one : null;
}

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
