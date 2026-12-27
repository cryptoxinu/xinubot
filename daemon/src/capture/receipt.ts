import { digitsOf } from '../trackers/values.ts';
import names from '../../../shared/grammar/names.json' with { type: 'json' };
import { currenciesOf } from './numbers.ts';
import { tokensOf } from './tokens.ts';

/** What a receipt says: the shop, the day and what was paid. */
export interface Receipt {
  shop: string;
  day: string;
  total: { minor: number; currency: string };
}

const word = (names: string): string => `(?<!\\p{L})(?:${names.trim().replace(/\s*\n\s*/g, '')})(?!\\p{L})`;
const form = (names: string): RegExp => new RegExp(word(names), 'iu');

const TOTAL = form(`(?:grand |final )?total(?:e|betrag)?|amount (?:paid|due)|you paid|zu zahlen|zahlbetrag|
  gesamt(?:betrag|summe|preis)?|end(?:betrag|summe)|summe|rechnungsbetrag`);
/** A line with one of these is a part of the sum, or says something else of it. */
const PART =
  form(`sub[ -]?total|zwischensumme|savings?|saved|discount|items?|artikel|points|punkte|rabatt|ersparnis|netto|
  net|qty|quantity|anzahl`);
const TAX = form('tax(?:es)?|vat|gst|mwst|ust|steuer');
const WITH_TAX = form('incl|including|inkl|inklusive|brutto');
/** What comes on top by hand is on no line, so nobody can tell what was paid in the end. */
const TIP = form('tip|gratuity|trinkgeld');
/** Money that came back, or that nobody has paid yet. */
const NOT_PAID =
  form(`refund(?:ed)?|storno|gutschrift|erstattung|retoure|quote|quotation|estimate|pro ?forma|angebot|
  kostenvoranschlag|zahlbar|fällig|due (?:date|by|on)|payable|balance due|overdue|überweis(?:en|ung)|iban|mahnung`);
const INVOICE = form('invoice|rechnung');
const PAID =
  form(`visa|mastercard|maestro|girocard|amex|american express|debit|credit|kredit(?:karte)?|card|karte|
  kartenzahlung|contactless|kontaktlos|cash|bar|barzahlung|paid|bezahlt|gegeben|change|rückgeld|wechselgeld|apple pay|
  google pay|paypal|tendered`);
/** What stands at the top and is no name of a shop. */
const NO_SHOP =
  form(`receipt|invoice|rechnung|kassen(?:bon|beleg|zettel)|beleg|quittung|bon|copy|kopie|welcome|willkommen|
  thank|danke|tel|phone|telefon|uid|atu|vat|order|table|tisch|date|datum|www|cashier|kasse|total|summe`);

/** Two places behind the point, as every receipt of these currencies has them. */
const AMOUNT = /(?<![\d.,'’])(\d{1,3}(?:[.,'’ ]\d{3})+|\d+)[.,](\d{2})(?!\d|[.,]\d|\s?%)/gu;
const amountsIn = (line: string): number[] =>
  [...line.matchAll(AMOUNT)].flatMap(([, whole = '', cents = '']) => {
    const minor = Number(whole.replace(/\D/g, '')) * 100 + Number(cents);
    return Number.isSafeInteger(minor) && minor > 0 ? [minor] : [];
  });

/**
 * A receipt out of the words that were read in a picture (R-454): the total with its currency, the day and the shop. Null as
 * soon as one of them is missing or can be meant in two ways, and for whatever was not paid: a model looks at that.
 */
export function receiptOf(
  text: string,
  how: { today: string; currencies: ReadonlySet<string> },
): Receipt | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l !== '');
  if (NOT_PAID.test(text) || TIP.test(text) || (INVOICE.test(text) && !PAID.test(text))) return null;
  const total = totalOf(lines);
  if (total === null) return null;
  const currency = currencyIn(total.line, how.currencies) ?? currencyIn(text, how.currencies);
  if (currency === null || digitsOf(currency) !== 2) return null;
  const day = dayIn(text, how.today, currency);
  const shop = shopOf(lines);
  return day === null || shop === null ? null : { shop, day, total: { minor: total.minor, currency } };
}

/** Every line that says the total has to say the same one, and each of them one amount: of two nobody can tell which was paid. */
function totalOf(lines: readonly string[]): { minor: number; line: string } | null {
  const found = lines.flatMap((line, i) => {
    if (!TOTAL.test(line) || PART.test(line) || (TAX.test(line) && !WITH_TAX.test(line))) return [];
    const here = amountsIn(line);
    if (here.length > 0) return here.map((minor) => ({ minor, line }));
    // The figure can stand in a column of its own, which is read as the next line.
    const next = lines[i + 1] ?? '';
    const [alone, ...more] = amountsIn(next);
    return alone === undefined || more.length > 0 || /\p{L}{4}/u.test(next)
      ? []
      : [{ minor: alone, line: next }];
  });
  const [first, ...others] = found;
  return first === undefined || others.some((x) => x.minor !== first.minor) ? null : first;
}

/** The one currency that is named. A dollar is that of the country in which the owner has figures. */
function currencyIn(text: string, own: ReadonlySet<string>): string | null {
  const found = new Set(
    tokensOf(text).flatMap(({ word: w }) => {
      const codes = currenciesOf(w);
      const [one] = codes;
      if (codes.length < 2) return one ?? [];
      const known = codes.filter((c) => own.has(c));
      return known.length === 1 ? known : codes;
    }),
  );
  const [one, ...more] = found;
  return one === undefined || more.length > 0 ? null : one;
}

const MONTHS: Readonly<Record<string, number>> = { ...names.en.months, ...names.de.months };
/** Countries that write the month first. */
const MONTH_FIRST = new Set(['USD']);
const DAYS_BACK = 366;

/** The only day that stands there, when it has come and is no older than a year. */
function dayIn(text: string, today: string, currency: string): string | null {
  const found = new Set<string>();
  const add = (year: string, month: number, day: string): void => {
    const full = year.length === 2 ? 2000 + Number(year) : Number(year);
    try {
      const at = Temporal.PlainDate.from({ year: full, month, day: Number(day) }, { overflow: 'reject' });
      found.add(at.toString());
    } catch {
      // 31.02. is no day, and neither is a number that only looks like one.
    }
  };
  for (const [, y = '', m = '', d = ''] of text.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g))
    add(y, Number(m), d);
  for (const [, d = '', m = '', y = ''] of text.matchAll(
    /(?<![\d.])(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?!\d|\.\d)/g,
  ))
    add(y, Number(m), d);
  for (const [, a = '', b = '', y = ''] of text.matchAll(
    /(?<![\d/-])(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?![\d/-])/g,
  ))
    if (MONTH_FIRST.has(currency)) add(y, Number(a), b);
    else add(y, Number(b), a);
  for (const [, d = '', name = '', y = ''] of text.matchAll(
    /(?<!\d)(\d{1,2})(?:st|nd|rd|th|\.)?[ -]?(\p{L}{3,9})\.?,?[ -]?(\d{4})(?!\d)/gu,
  ))
    add(y, MONTHS[name.toLowerCase()] ?? 0, d);
  for (const [, name = '', d = '', y = ''] of text.matchAll(
    /(?<!\p{L})(\p{L}{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})(?!\d)/gu,
  ))
    add(y, MONTHS[name.toLowerCase()] ?? 0, d);
  const [one, ...more] = found;
  if (one === undefined || more.length > 0) return null;
  const back = Temporal.PlainDate.from(one).until(Temporal.PlainDate.from(today), {
    largestUnit: 'day',
  }).days;
  return back >= 0 && back <= DAYS_BACK ? one : null;
}

/** So far from the top the name of a shop can stand. */
const TOP = 3;
const MOST_NAME = 40;
function shopOf(lines: readonly string[]): string | null {
  const name = lines
    .slice(0, TOP)
    .find((l) => /\p{L}{2}/u.test(l) && !NO_SHOP.test(l) && !/\d{3}|\d[.,]\d|[@:/\\<>{}[\]]/.test(l));
  return name === undefined || name.length > MOST_NAME ? null : name;
}
