import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { lastingWords } from '../browser/write-words.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import type { RawBill, RawSum } from './bill-in-page.ts';
import { serviceOfPage } from './fields.ts';
import { type Money, bareSign, moneyOf, moneyText, signsOf, sumsIn } from './money.ts';

export interface CartLine {
  name: string;
  quantity: number;
  minor: number;
}
/** What the last page of a shop asks for, as code read it. Every text in it was written by the shop. */
export interface Cart {
  /** Its origin. */
  shop: string;
  /** Digest of the selected option. The page's internal identifiers stay out of storage. */
  method?: string;
  /** Who is paid, on the page of a service that takes payments for many sellers. A shop's own page is the shop's. */
  payee?: string;
  title: string;
  items: CartLine[];
  /** Shipping, taxes, fees and what is taken off. */
  extras: { name: string; minor: number }[];
  total: number;
  currency: string;
  delivery: string | null;
  /** Lines that say that something more is due at another time. */
  later: string[];
  /** Words of a charge that comes again. */
  repeats: string[];
  /** What is not plain on the page. The owner reads it, and nothing goes without them. */
  doubts: string[];
}
export type Unreadable = 'page' | 'total' | 'two_totals' | 'button' | 'items' | 'payee';

const MOST_LINES = 40;
const MOST_NAME = 160;

const NOT_THE_TOTAL =
  /\bsub[ -]?total|total (?:savings?|saved|discounts?|items?|tax(?:es)?|vat|shipping|weight|before|excl|excluding|due (?:later|at|on))|(?:savings?|discounts?|tax|vat|shipping|items?) total|before (?:tax|vat)|(?:excl|excluding|without) (?:tax|vat)/i;
const TOTAL =
  /\btotal\b|\bamount (?:due|to pay|payable)\b|\bbalance due\b|\byou(?:['’]ll| will)? pay\b|\bto pay\b|\bpay (?:now|today)\b|\bdue (?:now|today)\b/i;
const LATER =
  /\bdue (?:later|at|on|upon)\b|\bpa(?:y|id|yable) (?:later|at|on|upon)\b|\bremaining\b|\bdeposit\b/i;
const TAKEN_OFF =
  /\bdiscounts?\b|\bcoupon\b|\bpromo\w*\b|\bvoucher\b|\bgift ?card\b|\bsav(?:ings?|ed)\b|\bcredit\b/i;
const EXTRA =
  /\bsub[ -]?total\b|\btax(?:es)?\b|\bvat\b|\bgst\b|\bhst\b|\bpst\b|\bshipping\b|\bdelivery\b|\bpostage\b|\bhandling\b|\bfees?\b|\bsurcharge\b|\bservice\b|\btip\b|\bgratuity\b|\bdonation\b|\bpackaging\b|\brounding\b|\bpoints\b|\bbefore\b|\bexcl/i;
/** Told beside the total, and in it already. */
const INSIDE = /\bincl(?:\.|udes|uding|uded)?\b|\bof which\b|\bsub[ -]?total\b|\bbefore\b|\bexcl/i;
const OF_ALL_ITEMS = /^(?:items?|products?|goods|order|basket|bag|cart)(?: ?\(?\d+(?: items?)?\)?)?:?$/i;
const AGAIN =
  /\bevery (?:\d+ )?(?:day|week|month|quarter|year)s?\b|(?:\/|\bper |\ba )(?:week|month|mo|quarter|year|yr)\b|\b(?:weekly|monthly|quarterly|yearly|annually)\b|\bauto-?(?:renew\w*|ship\w*|deliver\w*)\b|\bsubscribe (?:and|&) save\b|\binstall?ments?\b/gi;
const LATER_LINE =
  /\bdue (?:later|at (?:pick|check|the|arrival)|on (?:arrival|delivery|pickup))|\bpa(?:y|id|yable) (?:later|at (?:pick|check|the|arrival)|on (?:arrival|delivery|pickup))|\bremaining balance\b|\bfinal (?:amount|price|total) (?:may|will|can)\b|\bestimated total\b|\bcustoms\b|\bimport (?:duty|duties|tax(?:es)?)\b|\bmay (?:change|vary)\b/i;

const isTotal = ({ label }: RawSum): boolean =>
  TOTAL.test(label) && !NOT_THE_TOTAL.test(label) && !LATER.test(label.replace(/\bpay (?:now|today)\b/i, ''));

const clean = (s: string, most = MOST_NAME): string => {
  const text = insideQuotes(s.replace(/\s+/gu, ' ').trim());
  return text.length > most ? `${text.slice(0, most - 1)}…` : text;
};

/** Words that come after "Pay" on such a page and begin no name. */
const NO_NAME =
  /^(?:with|by|now|in|using|later|another|securely|faster|over|here|this|the|your|on|to|for|from|and|or|as|at|via|once|today|full|total|amount|balance|deposit|invoice|online|card)\b/i;
const PAYEE: readonly RegExp[] = [
  /^(?:(?:sold by|pay to|payment to|paid to|bill(?:ed)? from)(?::| )|(?:seller|merchant|payee):) ?(.+)$/i,
  /^pay (?:securely|faster) (?:at|on|with) (.+?) and everywhere\b/i,
  /\byou (?:allow|authori[sz]e) (.+?) to (?:charge|debit)\b/i,
];
const PAYEE_ABOVE = /^(?:from|sold by|seller|merchant|payee|pay to|payment to|paid to|bill(?:ed)? from):?$/i;
/**
 * Who is paid, by the plain words of the page and never by its title. Null: it says so nowhere, or it names two. The page
 * is all that code can see: which account the service sends the money to stands on none.
 */
export function payeeOf({ text }: Pick<RawBill, 'text'>): string | null {
  const lines = text
    .split('\n')
    .map((l) => l.replace(/\s+/gu, ' ').trim())
    .filter((l) => l !== '');
  const found = lines.flatMap((line, i): string[] => {
    if (PAYEE_ABOVE.test(line)) return [lines[i + 1] ?? ''];
    const said = PAYEE.flatMap((how) => how.exec(line)?.[1] ?? []);
    if (said.length > 0) return said;
    const name = /^pay (.+)$/i.exec(line)?.[1] ?? '';
    return /^[\p{Lu}\p{N}]/u.test(name) && !NO_NAME.test(name) && sumsIn(name).length === 0 ? [name] : [];
  });
  const [name = ''] = found;
  const isPlain = /\p{L}/u.test(name) && name.length <= MOST_NAME && sumsIn(name).length === 0;
  const isOne = found.every((x) => x.toLowerCase() === name.toLowerCase());
  return isOne && isPlain ? clean(name) : null;
}

/** What it asks for, or what of it nobody can read without a doubt. `button`: the words of the one that is pressed. */
export function cartOf(page: RawBill, button: string): Cart | { unreadable: Unreadable } {
  if (page.isCut || !page.origin.startsWith('https://')) return { unreadable: 'page' };
  const sums = page.sums.filter((s) => !s.struck && !s.unseen);
  const totals = sums.filter((s) => !s.button && isTotal(s));
  const signs = signsOf([...totals.map((s) => s.row), page.text], page.origin);
  const moneyIn = (s: Pick<RawSum, 'text'>): Money | null => moneyOf(s.text, signs);

  const onButton = sumsIn(button).map((text) => moneyOf(text, signs));
  const found = totals.length > 0 ? totals.map((s) => (s.odd === null ? moneyIn(s) : null)) : onButton;
  if (found.length === 0 || found.includes(null)) return { unreadable: 'total' };
  const [total] = found;
  if (total === undefined || total === null || total.minor <= 0) return { unreadable: 'total' };
  const isTheTotal = (m: Money | null): boolean => m?.minor === total.minor && m.currency === total.currency;
  if (!found.every(isTheTotal)) return { unreadable: 'two_totals' };
  if (!onButton.every(isTheTotal)) return { unreadable: 'button' };
  // A second sum in the same row that nothing explains: another currency, or another price.
  const rows = new Set(totals.map((s) => s.rowId));
  const beside = sums.filter((s) => rows.has(s.rowId) && !isTotal(s) && !/\p{L}{2}/u.test(s.label));
  if (beside.some((s) => !isTheTotal(moneyIn(s)))) return { unreadable: 'two_totals' };

  const rest = sums.filter((s) => !s.button && !isTotal(s) && !rows.has(s.rowId));
  const others = [
    ...rest,
    ...sums.filter((s) => rows.has(s.rowId) && !isTotal(s) && /\p{L}{2}/u.test(s.label)),
  ];
  const isExtra = (s: RawSum): boolean =>
    EXTRA.test(s.label) ||
    TAKEN_OFF.test(s.label) ||
    OF_ALL_ITEMS.test(s.label) ||
    NOT_THE_TOTAL.test(s.label) ||
    LATER.test(s.label);
  const lines = itemsIn(
    rest.filter((s) => !isExtra(s)),
    totals.at(-1),
    moneyIn,
  );
  if (lines.length === 0 || lines.length > MOST_LINES) return { unreadable: 'items' };
  const extras = others.filter(isExtra).flatMap((s): (Cart['extras'][number] & { isInside: boolean })[] => {
    const m = moneyIn(s);
    if (m === null || m.currency !== total.currency) return [];
    const isOff = TAKEN_OFF.test(s.label) && m.minor > 0;
    const name = clean(s.label.replace(/[:\s]+$/u, ''));
    return [
      {
        name,
        minor: isOff ? -m.minor : m.minor,
        isInside: INSIDE.test(s.label) || OF_ALL_ITEMS.test(s.label),
      },
    ];
  });

  const text = page.text.split('\n').map((l) => l.replace(/\s+/gu, ' ').trim());
  const sign = bareSign(totals[0]?.text ?? sumsIn(button)[0] ?? '');
  const added = extras.filter((x) => !x.isInside).reduce((n, x) => n + x.minor, 0);
  const adds = [
    lines.reduce((n, l) => n + l.minor, 0) + added,
    lines.reduce((n, l) => n + l.minor * l.quantity, 0) + added,
  ].includes(total.minor);
  const seen = sums.filter((s) => s.odd !== null);
  const service = serviceOfPage(page.origin);
  const payee = service === null ? null : payeeOf(page);
  if (service !== null && payee === null) return { unreadable: 'payee' };
  return {
    ...(page.method === undefined ? {} : { method: sha256Hex(page.method) }),
    ...(payee === null ? {} : { payee }),
    ...{ shop: page.origin, title: clean(page.title), items: lines },
    extras: dedup(extras.map(({ name, minor }) => ({ name, minor }))),
    ...{ total: total.minor, currency: total.currency },
    delivery: page.delivery === null ? null : clean(page.delivery, 300),
    later: dedup(text.filter((l) => l.length <= 300 && LATER_LINE.test(l)).map((l) => clean(l))).slice(0, 5),
    repeats: dedup(
      [...lastingWords(page.text), ...(page.text.match(AGAIN) ?? [])].map((x) => clean(x.toLowerCase())),
    ).slice(0, 8),
    doubts: [
      // Every seller has this address, so an "Always" for it would be one for all of them (`whyOnce`).
      ...(service === null
        ? []
        : [
            `This page belongs to ${service}, which takes payments for many sellers. The page says that “${payee ?? ''}” is paid.`,
          ]),
      ...(sign !== null && signs.isGuess(sign)
        ? [`The page writes ${sign} and does not say which currency it means.`]
        : []),
      ...(adds ? [] : ['The lines that could be read do not add up to this sum.']),
      ...(seen.length > 0 ? ['A part of a price on the page could not be read for certain.'] : []),
    ],
  };
}
const dedup = <T>(all: readonly T[]): T[] => [...new Map(all.map((x) => [JSON.stringify(x), x])).values()];

/** What is bought stands in the same part of the page as the total, and nearer to it than what else the shop would sell. */
function itemsIn(
  sums: readonly RawSum[],
  total: RawSum | undefined,
  moneyIn: (s: RawSum) => Money | null,
): CartLine[] {
  const named = sums.filter((s) => /\p{L}{2}/u.test(s.row));
  const part = total?.within.find((id) => named.some((s) => s.within.includes(id)));
  const near =
    part === undefined ? (total === undefined ? named : []) : named.filter((s) => s.within.includes(part));
  const rows = new Map<number, RawSum[]>();
  for (const s of near) rows.set(s.rowId, [...(rows.get(s.rowId) ?? []), s]);
  return [...rows.values()].flatMap((row): CartLine[] => {
    const last = row.at(-1);
    const m = last === undefined ? null : moneyIn(last);
    if (last === undefined || m === null || m.minor < 0) return [];
    const bare = row
      .reduce((text, s) => text.replace(s.text, ' '), last.row)
      .replace(/\s+/gu, ' ')
      .trim();
    const count = QUANTITY.exec(bare);
    const quantity = Number(count?.slice(1).find((x) => x !== undefined) ?? 1);
    const name = clean(
      (count === null ? bare : bare.replace(count[0], ' ')).replace(/[\s:×|·-]+$|^[\s:×|·-]+/gu, ''),
    );
    return [
      { name: name === '' ? clean(bare) : name, quantity: quantity > 0 ? quantity : 1, minor: m.minor },
    ];
  });
}
const QUANTITY =
  /\b(?:qty|quantity|amount|count)\b\.?:? ?(\d{1,4})\b|(?:^|\s)(\d{1,4}) ?[×x](?=\s|$)|(?:^|\s)[×x] ?(\d{1,4})\b/iu;

/** What makes it the same purchase. */
export const cartKey = ({ shop, payee, items, total, currency, delivery }: Cart): string =>
  sha256Hex(
    canonicalJson({
      ...{ shop, items: items.map((i) => ({ ...i })), total, currency, delivery },
      ...(payee === undefined ? {} : { payee }),
    }),
  );

const sumText = (minor: number, currency: string): string => moneyText({ minor, currency });
export const totalText = ({ total, currency }: Pick<Cart, 'total' | 'currency'>): string =>
  sumText(total, currency);

export interface Shown {
  cart: Cart;
  /** Of the owner's own card: its name and the last digits. */
  card: string;
  button: string;
  /** Boxes that keep the card or make an account, which are left without a tick. */
  boxes: string[];
  /** The same was bought there a short time ago. */
  before: string | null;
  /** Why they are asked although this card is on "Always". */
  why: string | null;
}
/** What the owner reads and signs. Every line of the shop stands behind words of ours. */
export function billText({ cart, card, button, boxes, before, why }: Shown): string {
  const { items, extras, currency, delivery, later, repeats, doubts } = cart;
  const host = URL.parse(cart.shop)?.host ?? cart.shop;
  return [
    `Pay ${totalText(cart)} at ${host} with ${card}.`,
    ...(why === null ? [] : [`You are asked although this card is on “Always”: ${why}`]),
    ...(before === null ? [] : [before]),
    ...doubts,
    ...(repeats.length === 0
      ? []
      : [`It may be charged again: the page says ${repeats.map((x) => `“${x}”`).join(', ')}.`]),
    ...later.map((l) => `More may be due later: “${l}”`),
    'What the page says is bought:',
    ...items.map(
      (i) => `- ${i.quantity === 1 ? '' : `${i.quantity} × `}${i.name}: ${sumText(i.minor, currency)}`,
    ),
    ...(extras.length === 0
      ? []
      : ['Beside it:', ...extras.map((x) => `- ${x.name}: ${sumText(x.minor, currency)}`)]),
    delivery === null ? 'The page shows no address that it goes to.' : `It goes to: ${delivery}`,
    `The button that is pressed: “${clean(button)}”`,
    ...boxes.map((b) => `Left without a tick: “${clean(b)}”`),
  ].join('\n');
}
