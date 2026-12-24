import { CURRENCIES } from './numbers.ts';
import { fold } from './rows.ts';

/** What the name of a row says of its number, in English and in German, with the taxes of some other countries. */
export type TotalName =
  /** "Total", "Subtotal", "Total incl. VAT". */
  | 'total'
  /** "Total cost". */
  | 'total_of'
  /** "Subtotal flights", "Gross", "Amount due": a total only where its number is one. */
  | 'may_be'
  | 'net'
  | 'tax'
  /** "incl. VAT": a part of what stands there already. */
  | 'tax_within';

const PLAIN =
  /^(the )?(grand |sub-?)?(total|sum|in all|in total|altogether|all together|summe|gesamt|insgesamt|gesamtsumme|zusammen|totale|totaal)[:.]?$/iu;
/** Words that alone, as a label, mean the whole: "Total", and neither "Total budget" nor "Gesamtmiete". */
export const isPlainTotal = (label: string | undefined): boolean => PLAIN.test((label ?? '').trim());

const BASE = [
  '(?:the )?(?:(?:grand|overall|sub) ?)?(?:total|totals|sum)',
  'in all|in total|altogether|all together|(?:gesamt|zwischen|end)?summe|gesamt|insgesamt|zusammen',
  'gesamtbetrag|rechnungsbetrag|endbetrag|totale|subtotale|totaal|subtotaal|sous total',
].join('|');
const TAX =
  'vat|tax|taxes|mwst|mehrwertsteuer|ust|umsatzsteuer|steuern?|tva|iva|gst|hst|btw|moms|sales tax|value added tax';
const WITH =
  'incl|including|inclusive|inkl|inklusive|excl|excluding|exkl|with|without|before|after|plus|mit|ohne|vor|nach|zzgl';
const MORE = String.raw`(?: (?:(?:${WITH})(?: of)? (?:${TAX})|net|gross|netto|brutto|${CURRENCIES}|[€$£¥]))*`;
const COST =
  'costs?|price|amount|due|spent|paid|to pay|expenses|bill|charges|payable|kosten|preis|betrag|ausgaben';

const TOTAL = new RegExp(`^(?:${BASE})${MORE}$`, 'iu');
const TOTAL_OF = new RegExp(`^(?:(?:${BASE}) (?:${COST})${MORE}|gesamtkosten|gesamtpreis)$`, 'iu');
const NET = /^(?:net|netto|nettobetrag)(?: (?:total|amount|price|sum|betrag|summe))?$/iu;
const MAY_BE = new RegExp(
  [
    `^(?:${BASE}) .+$`,
    '^.+ (?:sub ?)?total$',
    '^(?:gross|brutto|bruttobetrag)(?: (?:total|amount|price|sum|betrag|summe))?$',
    '^(?:amount|balance|total) due$|^(?:to pay|payable|zu zahlen|invoice amount)$',
  ].join('|'),
  'iu',
);
const IDLE = /(?<!\p{L})(?:plus|zzgl|gesetzliche|statutory|at|the|a|of|total)(?!\p{L})/giu;
const WITHIN =
  /(?<!\p{L})(?:incl|included|including|inclusive|inkl|inklusive|of which|contains|davon|darin|enthaltene?)(?!\p{L})/iu;
const ONLY_TAX = new RegExp(`^(?:(?:${TAX})(?: |$))+$`, 'iu');

/** "VAT (19%):" is "vat", "Sub-total" is "sub total". */
const bare = (name: string): string =>
  fold(name)
    .replace(/\d+(?:[.,]\d+)?\s?%/g, ' ')
    .replace(/[^\p{L}\p{N}€$£¥]+/gu, ' ')
    .trim();

export function totalName(name: string): TotalName | undefined {
  if (name.length > 60) return undefined;
  const said = bare(name);
  if (TOTAL.test(said)) return 'total';
  const own = said.replace(WITHIN, ' ').replace(IDLE, ' ').replace(/\s+/g, ' ').trim();
  if (ONLY_TAX.test(own)) return WITHIN.test(said) ? 'tax_within' : 'tax';
  if (TOTAL_OF.test(said)) return 'total_of';
  if (NET.test(said)) return 'net';
  return MAY_BE.test(said) ? 'may_be' : undefined;
}
