import type { Json } from '@xinu/proto';
import { markOf } from '../../capture/mark.ts';
import type { Reader } from '../../engine/rows.ts';
import { dayOf, ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Keeper, KeptList, KeptWrite, ReadList } from '../../trackers/keeper.ts';
import { findCollection, liveRows } from '../../trackers/rows.ts';
import { askedBy, wordsOf } from '../../trackers/said.ts';
import { refuse } from '../../trackers/schema.ts';
import { type Collection, type Values, isEmpty, textOf } from '../../trackers/types.ts';
import { folded, same, sameKey, shown } from '../../trackers/values.ts';
import { columnNames, readExport } from './file-import.ts';
import { SaidWords } from './said.ts';
import { MAYBE, OF_CODE } from './same.ts';
import { ACCOUNTS, HOLDINGS, LOTS, TRANSACTIONS } from './trackers.ts';
import { type Found, only, rowMeant } from './which-row.ts';

const MONEY_TRACKERS: readonly string[] = [ACCOUNTS, HOLDINGS, LOTS, TRANSACTIONS];
/** From this age on a figure is told with its day (rule 31). */
const OLD_DAYS = 30;
const DAY_MS = 86_400_000;

/** Paid is less than zero, and got is more. */
const PAID =
  /(?<!\p{L})(?:(?:paid|pays?)(?! me)|spent|spend|bought|buy|costs?|bezahlt|ausgegeben|gekauft|gekostet|überwiesen)(?!\p{L})/iu;
/** "Was paid", "bezahlt bekommen": somebody else has paid. Whom, only the owner's own "I" proves. */
const WAS_PAID =
  /(?<!\p{L})(?:(?:was|were|been|being|be|am|are|is|get|gets|got|getting|[iI]['’]m|we['’]re)(?:\s+(?:just|also|already|only|finally))?\s+paid|bezahlt\s+(?:bekommen|bekam|gekriegt|worden)|(?:wurde|wurden|werde|werden|bekam|bekomme|bekommen|kriege|kriegte)\s[^.!?]*bezahlt)(?!\p{L})/iu;
const I_WAS_PAID =
  /(?<!\p{L})(?:(?:i|we)(?:['’]ve|\s+have|\s+had)?\s+(?:was|were|been|am|are|get|got)(?:\s+(?:just|also|already|only|finally))?\s+paid|(?:i['’]m|we['’]re)\s+paid|(?:ich|wir)\s[^.!?]*bezahlt\s+(?:bekommen|gekriegt)|(?:ich\s+(?:wurde|werde|bekam|bekomme)|wir\s+(?:wurden|werden|bekamen|bekommen))\s[^.!?]*bezahlt)(?!\p{L})/iu;
const GOT =
  /(?<!\p{L})(?:refund(?:ed)?|received?|earned|salary|(?:paid|pays?) me|erhalten|erstattet|gehalt|verdient)(?!\p{L})/iu;
const OWED =
  /[-−]\s?[€$£¥]?\s?\d|(?<!\p{L})(?:minus|overdrawn|overdraft|owes?|debt|in the red|überzogen|schulden?)(?!\p{L})/iu;

const refused = (reason: string, message: string, field?: string): XinuError =>
  new XinuError('policy_blocked', message, { reason, ...(field === undefined ? {} : { field }) });
const unsaid = (field: string): XinuError =>
  refused(
    'not_said',
    `${field} does not stand in the message of the owner. Leave it out, or ask them to say it: nothing that was worked out or read elsewhere is written here`,
    field,
  );

type Money = { minor: number; currency: string };
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

/** What only code writes, or the owner by hand. */
const BY_CODE: Readonly<Record<string, readonly string[]>> = {
  [ACCOUNTS]: ['dates'],
  [TRANSACTIONS]: OF_CODE,
};

/** `cost` is for one piece, and a quantity counts another thing in each row. */
const ADDS: Readonly<Record<string, readonly string[]>> = {
  [ACCOUNTS]: ['balance'],
  [TRANSACTIONS]: ['amount'],
};

/** Says what may stand in the rows of the trackers of money, and completes what the owner need not say (R-592). */
export class MoneyRows implements Keeper {
  readonly shows =
    'send_card.page with {"view":{"ready":"money"}} shows the owner their accounts, holdings and newest payments; code fills it';
  readonly #clock: Clock;
  readonly #used: () => void;
  /** `used`: told of each write, inside its transaction. */
  constructor(clock: Clock, used: () => void) {
    this.#clock = clock;
    this.#used = used;
  }

  row(r: Reader, w: KeptWrite): { key: Values; values: Values } {
    const { key, values } = w;
    this.#used();
    switch (w.by) {
      case 'taken':
        return { key, values };
      case 'hand':
        return this.#byHand(r, w);
      case 'list':
        // A line that says no figure, as one that belongs to what the owner said, makes nothing the file's.
        return {
          key,
          values: hasFigure(w.collection, values, null)
            ? this.#with(w.collection, values, { source: 'file' })
            : values,
        };
      case 'system':
        // What this part itself finds out about two rows of the same payment.
        if (w.collection.slug === TRANSACTIONS && Object.keys(values).every(isOfPair)) return { key, values };
        throw refused('reads_only', 'a system reads what the owner holds and writes nothing there');
      case 'photo':
        return this.#fromPhoto(w);
      case 'said':
      case 'run':
        return this.#fromWords(r, w);
    }
  }

  isOlder(now: Values, next: Values): boolean {
    const [there, given] = [textOf(now['as_of']), textOf(next['as_of'])];
    return there !== '' && given !== '' && given < there;
  }

  age(r: Reader, data: Values): string | null {
    const day = textOf(data['as_of']);
    if (day === '') return null;
    const days = dayNumber(this.#today(r)) - dayNumber(day);
    return days > OLD_DAYS ? `as of ${day}, ${days} days ago: say the day with it` : null;
  }

  doubt(data: Values): string | null {
    const others = textOf(data[MAYBE]);
    return others === ''
      ? null
      : `may be the same payment as the one with ref ${others.replaceAll('\n', ' or ')}. The owner is asked. Until then leave this row out of a sum, and say so`;
  }

  adds(slug: string): readonly string[] {
    return ADDS[slug] ?? [];
  }
  counted(data: Values): Values {
    if (this.doubt(data) === null) return data;
    const others = textOf(data[MAYBE]).replaceAll('\n', ' or ');
    return { ...data, amount: null, [MAYBE]: `${shown(data['amount'])}, maybe the same as ${others}` };
  }

  names(slug: string): string[] {
    return columnNames(slug);
  }
  replaces(slug: string): string | null {
    return slug === HOLDINGS ? LOTS : null;
  }
  list(r: Reader, l: KeptList): ReadList {
    const { space, slug } = l.collection;
    if (slug === LOTS) refuse('collection', `is filled with ${HOLDINGS}: give the file to that one`);
    const rowsOf = (of: string): Values[] => liveRows(r, { space, slug: of }).map((x) => x.data);
    const accounts = findCollection(r, space, ACCOUNTS);
    return readExport(l, {
      ...{ today: this.#today(r), zone: ownerZone(r), there: rowsOf(slug) },
      ...{ accounts: rowsOf(ACCOUNTS), lots: slug === HOLDINGS ? rowsOf(LOTS) : [] },
      keepsDays: accounts === null || accounts.schema.fields.some((f) => f.name === 'dates'),
    });
  }

  #today(r: Reader): string {
    return dayOf(this.#clock.now(), ownerZone(r)).name;
  }
  /** Only into fields that the tracker has: its file is the owner's, who may have taken one away. */
  #with(c: Collection, values: Values, more: Values): Values {
    const has = (f: string): boolean => c.schema.fields.some((x) => x.name === f);
    return { ...values, ...Object.fromEntries(Object.entries(more).filter(([f]) => has(f))) };
  }

  /** What the owner does by hand holds. A new figure is of today, unless they say of when. */
  #byHand(r: Reader, w: KeptWrite): { key: Values; values: Values } {
    const { collection, now, key, values } = w;
    const given = { ...key, ...values };
    if (!hasFigure(collection, given, now)) return { key, values };
    const today = this.#today(r);
    if (collection.slug !== TRANSACTIONS) {
      const isDated = !isEmpty(given['as_of']) && !same(given['as_of'], now?.['as_of']);
      const as_of = isDated ? {} : { as_of: today };
      return { key, values: this.#with(collection, values, { ...as_of, source: 'owner' }) };
    }
    const more = {
      source: 'owner',
      ...(isEmpty(given['date']) && isEmpty(now?.['date']) ? { date: today } : {}),
    };
    const isNew = now === null && isEmpty(given['ref']);
    return {
      key: isNew ? { ...key, ref: refOf('hand', String(this.#clock.now()), given) } : key,
      values: this.#with(collection, values, more),
    };
  }

  /** A receipt that the owner has photographed: code has read what was paid, to whom and on which day (R-454). */
  #fromPhoto({ collection: c, values, said = '' }: KeptWrite): { key: Values; values: Values } {
    const { amount, text, date } = values;
    if (c.slug !== TRANSACTIONS || isEmpty(amount) || isEmpty(date))
      throw refused('not_said', 'only what was paid is taken from a receipt');
    return {
      key: { ref: refOf('photo', said, values) },
      values: { amount, text, date, source: 'file' } as Values,
    };
  }

  /** Rule 28: every figure and every name stands in the message of the owner that the run answers. */
  #fromWords(r: Reader, w: KeptWrite): { key: Values; values: Values } {
    const { collection: c } = w;
    if (c.slug === LOTS)
      throw refused(
        'from_a_file',
        `lots come with a file of the broker. What the owner says goes into ${HOLDINGS}`,
      );
    const own = Object.keys({ ...w.key, ...w.values }).find((f) => isOfCode(c, f));
    if (own !== undefined) throw refused('by_code', `${own} is written by code. Leave it out`, own);
    const message = messageOf(r, w);
    if (message === null || message.words.trim() === '')
      throw refused('not_said', 'only what the owner says themselves is written here, or a file they give');
    const words = new SaidWords(message.words);
    const { source, ...values } = w.values;
    void source;
    const rows = liveRows(r, c).map((x) => x.data);
    const found =
      w.now !== null
        ? { key: w.key, row: w.now, more: {} }
        : c.slug === TRANSACTIONS
          ? transactionMeant(rows, w.key, values)
          : this.#named(r, c, { ...w.key, ...only(values, c.schema.key) }, words);
    const { key, row, more } = found;
    const rest = { ...without(values, Object.keys(key)), ...more };

    const today = this.#today(r);
    const out: Values = {};
    for (const [field, v] of Object.entries(rest)) {
      out[field] = v;
      if (isEmpty(v) || same(v, row?.[field])) continue;
      out[field] = this.#checked(r, c, { field, v, words, today });
    }
    if (c.slug !== TRANSACTIONS) {
      const isDated = !isEmpty(out['as_of']);
      // An old figure that they say again is one of today, though it is the same.
      const isSaid = saysFigure(c, out, words);
      const as_of = !isDated && (row === null || isSaid || hasFigure(c, out, row)) ? { as_of: today } : {};
      return { key, values: this.#with(c, out, { ...as_of, source: 'owner' }) };
    }
    if (row !== null) return { key, values: this.#with(c, out, { source: 'owner' }) };
    if (isEmpty(out['amount'])) refuse('amount', 'has to be there: what was paid, less than zero, or got');
    const { account } = key;
    if (!isEmpty(account) && !words.names(textOf(account))) throw unsaid('account');
    // The day that code adds is no part of the mark, and the same payment written again after midnight keeps its own.
    const ref = refOf('said', message.id, { ...out, ...key });
    const isThere = rows.some((x) => sameKey(x['ref'], ref));
    const date = isEmpty(out['date']) && !isThere ? { date: today } : {};
    return { key: { ...key, ref }, values: this.#with(c, { ...out, ...date }, { source: 'owner' }) };
  }

  #named(r: Reader, c: Collection, given: Values, words: SaidWords): Found {
    const rows = liveRows(r, c).map((x) => x.data);
    const meant = rowMeant(rows, c.schema.key, given, (name) => words.names(name));
    if ('unsaid' in meant) throw unsaid(meant.unsaid);
    if ('several' in meant)
      throw refused(
        'which_row',
        `${meant.several} rows fit what the owner said. Look at them with query and ask which one they mean`,
      );
    if (meant.row === null && c.slug === HOLDINGS && isEmpty(meant.key['instrument']))
      refuse('instrument', 'has to say what they hold');
    return meant;
  }

  #checked(r: Reader, c: Collection, o: { field: string; v: Json; words: SaidWords; today: string }): Json {
    const { field, v, words, today } = o;
    switch (c.schema.fields.find((f) => f.name === field)?.type) {
      case 'number':
        if (Number(v) < 0) refuse(field, 'is not less than zero');
        if (!words.number(v)) throw unsaid(field);
        return v;
      case 'money':
        return this.#amount(r, c, { field, v: v as Money, words });
      case 'date':
        if (textOf(v) > today) refuse(field, 'is a day that has come');
        return v;
      case 'text':
        if (!words.names(textOf(v))) throw unsaid(field);
        return v;
      case 'datetime':
      case 'person':
      case 'select':
      case 'url':
      case undefined:
        return v;
    }
  }

  #amount(r: Reader, c: Collection, o: { field: string; v: Money; words: SaidWords }): Json {
    const { field, v, words } = o;
    if (!words.amount(v)) throw unsaid(field);
    const how = words.currency(v.currency);
    if (how === 'another') throw unsaid(`the currency of ${field}`);
    if (how === 'none' && !isOnlyOne(currenciesIn(r, c.space), v.currency))
      throw refused('which_currency', 'the owner named no currency. Ask which one it is', field);
    const size = Math.abs(v.minor);
    if (field === 'cost') return { ...v, minor: size };
    if (field !== 'amount') {
      if (v.minor < 0 && !words.has(OWED)) refuse(field, 'is less than zero only when the owner says so');
      return v;
    }
    // Where the words do not prove which way it went, the sign is the one that was given: code never guesses it.
    const [isPaid, isGot] = [
      words.has(PAID) && !words.has(WAS_PAID),
      words.has(GOT) || words.has(I_WAS_PAID),
    ];
    return isPaid === isGot ? v : { ...v, minor: isPaid ? -size : size };
  }
}

/** The fields that joining two rows of one payment writes. */
const isOfPair = (field: string): boolean => field === 'account' || OF_CODE.includes(field);

const without = (values: Values, fields: readonly string[]): Values =>
  Object.fromEntries(Object.entries(values).filter(([f]) => !fields.includes(f)));

/** Whether a quantity or an amount is another one than before. What code found out about a row is no figure of it. */
const hasFigure = (c: Collection, given: Values, now: Values | null): boolean =>
  c.schema.fields.some(
    ({ name, type }) =>
      (type === 'number' || type === 'money') &&
      !isOfCode(c, name) &&
      !isEmpty(given[name]) &&
      !same(given[name], now?.[name]),
  );
const isOfCode = (c: Collection, field: string): boolean => BY_CODE[c.slug]?.includes(field) === true;

/** Whether the owner names one of these quantities or amounts, be it another one than before or not. */
const saysFigure = (c: Collection, given: Values, words: SaidWords): boolean =>
  c.schema.fields.some(({ name, type }) => {
    const v = given[name];
    if (isEmpty(v)) return false;
    return type === 'number'
      ? words.number(v ?? null)
      : type === 'money' && words.amount(v as unknown as Money);
  });

/** The message whose words count, with what the owner typed or spoke in it. */
function messageOf(r: Reader, w: KeptWrite): { id: string; words: string } | null {
  if (w.said !== undefined) return { id: w.said, words: wordsOf(r, w.said) };
  const asked = w.runId === undefined ? [] : askedBy(r, w.runId).filter((m) => m.isTheirs);
  const last = asked.at(-1);
  return last === undefined ? null : { id: last.id, words: asked.map((m) => m.words).join('\n') };
}

/** A payment that is there is known by its mark. For a new one, code makes the mark. */
function transactionMeant(rows: readonly Values[], key: Values, values: Values): Found {
  const given = { ...values, ...only(key, ['account', 'ref']) };
  const { ref, account } = given;
  const own = only(given, ['account']);
  const fitting = isEmpty(ref) ? [] : rows.filter((x) => sameKey(x['ref'], ref));
  const [row] = fitting.length > 1 ? fitting.filter((x) => sameKey(x['account'], account)) : fitting;
  if (row === undefined) return { key: { ...own, ref: ref ?? null }, row: null, more: {} };
  return {
    ...{ key: only(row, ['account', 'ref']), row },
    // Saying from which account it was is a change of this row, and no other one.
    more: sameKey(row['account'], account) ? {} : own,
  };
}

/** The same payment out of the same message has the same mark, so that nothing is written twice. */
const refOf = (kind: 'said' | 'hand' | 'photo', of: string, v: Values): string =>
  markOf(kind, of, [v['account'], v['date'], v['amount'], folded(textOf(v['text']))]);

/** The currencies in which the owner has figures in this space already. */
function currenciesIn(r: Reader, space: string): Set<string> {
  const found = new Set<string>();
  for (const slug of MONEY_TRACKERS)
    for (const { data } of liveRows(r, { space, slug }))
      for (const v of Object.values(data)) {
        const currency = typeof v === 'object' && v !== null && !Array.isArray(v) ? v['currency'] : null;
        if (typeof currency === 'string') found.add(currency);
      }
  return found;
}
const isOnlyOne = (all: ReadonlySet<string>, one: string): boolean => all.size === 1 && all.has(one);
