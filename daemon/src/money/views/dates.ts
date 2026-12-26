import type { WholeCell } from '../../documents/query/whole.ts';
import { AskFirst } from '../../trackers/keeper.ts';
import { type Order, type Read, bothWays, dayIn, dayOfText } from './cells.ts';

const ORDERS: readonly Order[] = ['dmy', 'mdy'];
/** What the row of an account keeps: how the files of this bank write a day. */
const KEPT: Readonly<Record<Order, string>> = { dmy: 'day_first', mdy: 'month_first' };
export const orderKept = (value: string): Order | undefined => ORDERS.find((o) => KEPT[o] === value);
export const keptAs = (order: Order): string => KEPT[order];

const MONTHS = [
  ...['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October'],
  ...['November', 'December'],
];
/** `5 April 2024`, which nobody reads in two ways. */
function dayInWords(day: string): string {
  const [year = '', month = '', date = ''] = day.split('-');
  return `${Number(date)} ${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

/** Where people write one order and no other. Of the rest of the world nobody can say, so they are asked. */
const MONTH_FIRST =
  /^(?:US\/|Pacific\/Honolulu$|America\/(?:New_York|Chicago|Denver|Phoenix|Los_Angeles|Anchorage|Detroit|Boise|Adak|Juneau|Sitka|Nome|Yakutat|Metlakatla|Menominee|Indiana\/|Kentucky\/|North_Dakota\/))/;
const DAY_FIRST =
  /^(?:(?:Europe|Africa|Australia)\/|Pacific\/Auckland$|Asia\/(?:Kolkata|Singapore|Dubai)$|America\/(?:Mexico_City|Sao_Paulo)$)/;
/** Names of columns, as `plainName` has them, in languages that write the day first wherever they are spoken. */
const DAY_FIRST_WORDS = new Set([
  ...['datum', 'buchungstag', 'buchungsdatum', 'buchung', 'umsatzdatum', 'valuta', 'valutadatum', 'betrag'],
  ...['wertstellung', 'kursdatum', 'kaufdatum', 'währung', 'umsatz', 'verwendungszweck', 'bezeichnung'],
  ...['dateopération', 'datedelopération', 'datevaleur', 'montant', 'libellé', 'devise', 'quantité'],
  ...['fecha', 'fechaoperación', 'fechavalor', 'importe', 'concepto', 'divisa', 'moneda', 'cantidad'],
]);

export interface Place {
  /** The zone of the owner. */
  zone: string;
  /** The names of the columns, plain. */
  columns: readonly string[];
  /** What the file counts in. */
  currencies: ReadonlySet<string>;
}
/** The order that goes without saying: the language of the file says it, or the zone, as long as its money is of there. */
function orderOfPlace({ zone, columns, currencies }: Place): Order | null {
  if (columns.some((c) => DAY_FIRST_WORDS.has(c))) return 'dmy';
  const isDollars = currencies.has('USD');
  if (MONTH_FIRST.test(zone))
    return currencies.size === 0 || (isDollars && currencies.size === 1) ? 'mdy' : null;
  return DAY_FIRST.test(zone) && !isDollars ? 'dmy' : null;
}

/** The one order in which every day of a file is one that has come. Null when both are, or none is. */
export function orderShown(texts: readonly string[], today: string): Order | null {
  const all = texts.flatMap((text) => {
    const both = bothWays(text);
    // `20-30-40` is a number of a bank, and no day in any order.
    return both === null || Object.keys(both).length === 0 ? [] : [both];
  });
  const whole = ORDERS.filter((o) => all.every((d) => d[o] !== undefined));
  const [one] = whole;
  if (whole.length === 1 && one !== undefined) return one;
  const come = whole.filter((o) => all.every((d) => (d[o] ?? '') <= today));
  return come.length === 1 ? (come[0] ?? null) : null;
}

/** How the days of one file are read: as its own lines show it, as the owner once said for this bank, or by the place. */
export class FileDays {
  readonly #o: {
    texts: readonly string[];
    today: string;
    kept: Order | null;
    place: Place;
    account: string;
    answered: (prompt: string) => string | null;
  };
  #order: Order | null;
  #by: 'file' | 'kept' | 'place' | 'owner' | null;

  constructor(o: {
    /** The texts of the file that are days. */
    texts: readonly string[];
    today: string;
    kept: Order | null;
    place: Place;
    account: string;
    /** What the owner chose on the card of this question. Null: they were not asked. */
    answered: (prompt: string) => string | null;
  }) {
    this.#o = o;
    this.#order = orderShown(o.texts, o.today);
    this.#by = this.#order === null ? null : 'file';
  }

  in(cell: WholeCell | undefined): Read<string> {
    const day = dayIn(cell, this.#order);
    if (day !== 'open' || cell === undefined) return day === 'open' ? 'bad' : day;
    this.#settle(typeof cell.value === 'string' ? cell.value : cell.shown);
    const now = dayIn(cell, this.#order);
    return now === 'open' ? 'bad' : now;
  }
  of(text: string): string | null {
    if (dayOfText(text, this.#order) === 'open') this.#settle(text);
    const day = dayOfText(text, this.#order);
    return day === 'open' ? null : day;
  }

  /** What is to be kept for the next file of this bank. Null: nothing new, or nothing that is sure. */
  get news(): Order | null {
    const isSure = this.#by === 'file' || this.#by === 'owner';
    return isSure && this.#order !== this.#o.kept ? this.#order : null;
  }
  /** What the owner has to be told, as nobody has said it: how the days were read. */
  get says(): string {
    if (this.#by !== 'place') return '';
    return ` Its dates were read with the ${this.#order === 'dmy' ? 'day' : 'month'} first.`;
  }

  #settle(text: string): void {
    const { kept, place, account, answered } = this.#o;
    const by = kept !== null ? 'kept' : 'place';
    const order = kept ?? orderOfPlace(place);
    if (order !== null) {
      [this.#order, this.#by] = [order, by];
      return;
    }
    const both = bothWays(text) ?? {};
    const options = ORDERS.map((o) => ({
      order: o,
      text: `${dayInWords(both[o] ?? '')} (${o === 'dmy' ? 'day' : 'month'} first)`,
    }));
    const prompt = `What day is ${text.trim()} in ${account === '' ? 'this file' : `the files of ${account}`}?`;
    const answer = answered(prompt);
    const chosen = options.find((x) => x.text === answer);
    if (chosen === undefined)
      throw new AskFirst(
        prompt,
        options.map((x) => x.text),
      );
    [this.#order, this.#by] = [chosen.order, 'owner'];
  }
}
