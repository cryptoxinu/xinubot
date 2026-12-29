import { daysIn, oneDay } from '../days.ts';
import {
  amountsIn,
  dayBeside,
  holdsReference,
  isEnglish,
  linesOf,
  oneAmount,
  parcelsIn,
  referenceIn,
  says,
  trackingIn,
  withoutAsides,
} from '../text.ts';
import type { Amount, Candidate, Fields } from '../types.ts';
import { MORNING, clockAt, dayWords, plusDays } from '../words.ts';
import { factsOf } from './order-facts.ts';
import {
  DAY,
  type Guess,
  type Read,
  cut,
  isPast,
  made,
  nameOf,
  provenHouse,
  senderOf,
  sentencesFor,
  shownAs,
  strangeness,
  wordsOf,
} from './read.ts';

// What a sender tells the owner of: something to pay, something that goes on or runs out, a parcel.

/** Its own words, without what holds only for others: "if you have paid already, ignore this". */
const textOf = (r: Read): string => withoutAsides(wordsOf(r));
/** Lines that say something, and with each the next one where the value stands below its name. */
const near = (
  lines: readonly string[],
  isIt: (s: string) => boolean,
  has: (s: string) => boolean,
): string[] => lines.flatMap((s, n) => (isIt(s) ? [has(s) ? s : `${s} ${lines[n + 1] ?? ''}`.trim()] : []));
const shownSender = (r: Read, house: string): string => shownAs(senderOf(r), house);
const told = (r: Read): string => `A mail of ${dayWords(r.day, r.today)} says so`;

interface Due {
  day: string | null;
  amount: Amount | null;
  reference: string | null;
  quote?: string;
  /** Its day was over when they wrote. */
  isLate: boolean;
}
const LATE_DAYS = 3;
const OPEN_DAYS = 30;
function billsIn(r: Read, house: string): Guess[] {
  const d = dueOf(r);
  if (d === null || (d.day === null && d.amount === null)) return [];
  // The first bill of anybody is what a fraud looks like, so one of those is never sure.
  const isWhole = d.day !== null && d.amount !== null && d.reference !== null && !d.isLate;
  return [{ kind: 'bill', isSure: isWhole && r.wasBefore, make: (line) => billed(r, house, d, line) }];
}
function billed(r: Read, house: string, d: Due, line: string | null): Candidate {
  const clock = d.day === null ? undefined : clockAt(d.day, MORNING, r.zone);
  const what = d.amount === null ? 'the bill' : d.amount.text;
  const when =
    d.day === null
      ? ''
      : d.isLate
        ? `, due since ${dayWords(d.day, r.today)}`
        : ` by ${dayWords(d.day, r.today)}`;
  const missing =
    d.day === null
      ? ' It names no day that is clear.'
      : d.amount === null
        ? ' It names no amount that is clear.'
        : '';
  const quote = d.quote ?? line ?? undefined;
  const c = made(r, {
    ...{
      kind: 'bill',
      // The day is part of it, as many write the same number on the bill of every month.
      key: `${house}:${d.day ?? r.day}:${d.reference ?? (d.amount === null ? '' : `${d.amount.minor}${d.amount.currency}`)}`,
      alike: house,
    },
    title: `Pay ${what} to ${shownSender(r, house)}${when}`,
    why: `${told(r)}${d.reference === null ? '' : `, reference ${d.reference}`}.${missing} I pay nothing myself.`,
    ...(quote === undefined ? {} : { quote }),
    ...(clock === undefined
      ? { endsAt: r.w.date + OPEN_DAYS * DAY }
      : { clock, endsAt: (d.isLate ? r.w.date : clock) + 14 * DAY }),
    fields: {
      ...{ who: nameOf(senderOf(r)), domain: house, ...strangeness(r) },
      ...(d.day === null ? {} : { day: d.day }),
      ...(d.amount === null ? {} : { amount: d.amount }),
      ...(d.reference === null ? {} : { reference: d.reference }),
    },
  });
  return says('reminder', textOf(r)) ? { ...c, isAgain: true } : c;
}
function dueOf(r: Read): Due | null {
  const text = textOf(r);
  const said = factsOf(r.w.body.html).find((f) => f.type === 'Invoice');
  const isTold = said !== undefined && !said.isPaid && (said.day !== undefined || said.amount !== undefined);
  if (
    said?.isPaid === true ||
    (!isTold && (!isEnglish(text) || says('due_none', text) || says('paid', text)))
  )
    return null;
  const lines = linesOf(text);
  const isDue = (s: string): boolean => says('due', s) || says('amount_due', s);
  if (!isTold && !lines.some((s) => isDue(s) || says('bill', s))) return null;
  const rows = near(lines, isDue, (s) => daysIn(s, r.day).length > 0);
  const days = [...new Set(rows.flatMap((s) => dayBeside(s, ['due', 'amount_due'], r.day) ?? []))];
  const day = said?.day ?? (days.length === 1 ? (days[0] ?? null) : null);
  const quote = rows.find((s) => daysIn(s, r.day).length > 0);
  const isOver = day !== null && isPast(r, day);
  // An old one that was found today is over. One that somebody has just written about is late.
  if (isOver && (r.now - r.w.date > LATE_DAYS * DAY || day > r.day)) return null;
  return {
    ...{ day, amount: said?.amount ?? amountOf(lines), isLate: isOver },
    reference: said?.reference ?? referenceIn(text, r.day),
    ...(quote === undefined ? {} : { quote }),
  };
}
/** What is to be paid by its name, else the total, else the only one there. Of two under one name nobody can tell. */
function amountOf(lines: readonly string[]): Amount | null {
  for (const list of ['amount_due', 'total', 'due', 'bill'] as const) {
    const under = near(
      lines,
      (s) => says(list, s),
      (s) => amountsIn(s).length > 0,
    ).join('\n');
    if (amountsIn(under).length > 0) return oneAmount(under);
  }
  return oneAmount(lines.join('\n'));
}
/** Whether a mail of the same sender tells that this bill was paid: by its number, or else by its amount and a word for it. */
export function isReceiptOf(r: Read, f: { fields: Fields }): boolean {
  const { domain, reference, amount } = f.fields;
  if (domain === undefined || provenHouse(r) !== domain) return false;
  const text = textOf(r);
  if (!isEnglish(text) || !says('paid', text) || (says('due', text) && !says('paid', r.m.subject)))
    return false;
  const names = reference !== undefined && holdsReference(text, reference);
  // Another number is another bill, though it costs the same.
  const other = referenceIn(text, r.day);
  if (reference !== undefined && other !== null) return names;
  return (
    names ||
    (amount === undefined
      ? says('paid', r.m.subject)
      : amountsIn(text).some((x) => x.minor === amount.minor && x.currency === amount.currency))
  );
}

/** The day of a sentence, else the one that stands beside the words for it, else the only one that is still to come. */
function dayFor(r: Read, line: string | null, list: 'renews' | 'expires'): string | null {
  const own = line === null ? null : oneDay(line, r.day);
  if (own !== null) return isPast(r, own) ? null : own;
  const lines = linesOf(textOf(r));
  const rows = near(
    lines,
    (s) => says(list, s),
    (s) => daysIn(s, r.day).length > 0,
  );
  const said = [...new Set(rows.flatMap((s) => dayBeside(s, [list], r.day) ?? []))];
  const ahead = [...new Set(daysIn(lines.join('\n'), r.day).map((d) => d.day))].filter((d) => d > r.day);
  const [day, ...more] = said.length > 0 ? said : ahead;
  return day === undefined || more.length > 0 || isPast(r, day) ? null : day;
}
const quoteFor = (r: Read, line: string | null, list: 'renews' | 'expires'): string =>
  line ??
  sentencesFor(r).find((s) => says(list, s) && daysIn(s, r.day).length > 0) ??
  sentencesFor(r).find((s) => says(list, s)) ??
  r.m.subject;

const LEAD_DAYS = 7;
/** Something goes on by itself, and costs again, from a day that is said. */
function renewed(r: Read, house: string, line: string | null): Candidate | null {
  const day = dayFor(r, line, 'renews');
  if (day === null) return null;
  const quote = quoteFor(r, line, 'renews');
  const amount = oneAmount(quote) ?? oneAmount(textOf(r));
  const clock = clockAt(day, MORNING, r.zone);
  const isYearly = /\b(?:annual|annually|yearly|year)\b/i.test(r.m.text);
  return made(r, {
    ...{ kind: 'renewal', key: `${house}:${day}`, alike: house, quote, clock },
    title: `${shownSender(r, house)} renews on ${dayWords(day, r.today)}${amount === null ? '' : ` for ${amount.text}`}`,
    why: `${told(r)}. I cancel nothing myself.`,
    showsAt: Math.max(r.now, clockAt(plusDays(day, -LEAD_DAYS), MORNING, r.zone)),
    endsAt: clock + DAY,
    fields: {
      ...{ who: nameOf(senderOf(r)), domain: house, day, ...strangeness(r) },
      ...(amount === null ? {} : { amount }),
      ...(isYearly ? { yearly: true } : {}),
    },
  });
}
export const isCancelled = (r: Read, f: { fields: Fields }): boolean =>
  f.fields.domain !== undefined &&
  provenHouse(r) === f.fields.domain &&
  isEnglish(r.m.text) &&
  says('cancelled', r.m.text);

const EXPIRY_LEAD = 14;
const PAPER_LEAD = { card: 30, identity: 210 } as const;
/** Something of the owner's runs out: a passport, a card, a licence. */
function expiring(r: Read, house: string, line: string | null): Candidate | null {
  const day = dayFor(r, line, 'expires');
  if (day === null) return null;
  const quote = quoteFor(r, line, 'expires');
  const about = `${r.m.subject}\n${quote}`;
  const paper = says('identity', about) ? 'identity' : says('card', about) ? 'card' : undefined;
  const clock = clockAt(day, MORNING, r.zone);
  const lead = paper === undefined ? EXPIRY_LEAD : PAPER_LEAD[paper];
  return made(r, {
    ...{ kind: 'expiry', key: `${house}:${day}`, alike: house, quote, clock },
    title: `Runs out on ${dayWords(day, r.today)}: ${cut(quote, 120)}`,
    why: `${shownSender(r, house)} wrote this on ${dayWords(r.day, r.today)}.`,
    showsAt: Math.max(r.now, clockAt(plusDays(day, -lead), MORNING, r.zone)),
    endsAt: clock + 7 * DAY,
    fields: {
      ...{ who: nameOf(senderOf(r)), domain: house, day, ...strangeness(r) },
      ...(paper === undefined ? {} : { paper }),
    },
  });
}

/** A parcel that is on its way: by its number, by the number of the order, or by the conversation that tells of it. */
function parcel(r: Read, house: string): Candidate | null {
  if (isDelivered(r)) return null;
  const text = textOf(r);
  const said = factsOf(r.w.body.html).find((f) => f.type === 'ParcelDelivery');
  if (said === undefined && (!isEnglish(text) || !says('parcel', text))) return null;
  const numbers = parcelsIn(text);
  const number =
    said?.number ?? (numbers.length === 1 ? numbers[0] : numbers.length === 0 ? trackingIn(text) : undefined);
  const reference = referenceIn(text, r.day);
  const lines = linesOf(text);
  const rows = near(
    lines,
    (s) => says('arrives', s),
    (s) => daysIn(s, r.day).length > 0,
  );
  const days = [...new Set(rows.flatMap((s) => dayBeside(s, ['arrives'], r.day) ?? []))];
  const day = said?.day ?? (days.length === 1 ? (days[0] ?? null) : null);
  if (day !== null && isPast(r, day)) return null;
  const clock = day === null ? undefined : clockAt(day, MORNING, r.zone);
  const what = said?.what === undefined ? 'A parcel' : cut(said.what, 20);
  const named =
    number === undefined || number === null
      ? reference === null
        ? ''
        : ` It is of order ${reference}.`
      : ` Its number is ${number.toUpperCase()}.`;
  return made(r, {
    kind: 'delivery',
    key: `${house}:${number?.toUpperCase() ?? reference ?? r.w.threadId}`,
    alike: house,
    title: `${what} from ${shownSender(r, house)}${day === null ? ' is on its way' : ` comes on ${dayWords(day, r.today)}`}`,
    why: `${told(r)}.${named}`,
    ...(clock === undefined ? {} : { clock }),
    endsAt: clock === undefined ? r.w.date + 14 * DAY : clock + 5 * DAY,
    fields: {
      ...{ who: nameOf(senderOf(r)), domain: house, ...strangeness(r) },
      ...(number === undefined || number === null ? {} : { number: number.toUpperCase() }),
      ...(reference === null ? {} : { reference }),
      ...(day === null ? {} : { day }),
    },
  });
}
const isDelivered = (r: Read): boolean => {
  if (factsOf(r.w.body.html).some((f) => f.type === 'ParcelDelivery' && f.isDelivered)) return true;
  const text = textOf(r);
  return isEnglish(text) && says('delivered', text) && !says('delivered_none', text);
};
/** A delivery can also come directly from the carrier that issued the number. */
export function carrierFor(house: string, number: string): boolean {
  if (house === 'ups.com') return /^1Z[0-9A-Z]{16}$/i.test(number);
  if (house === 'usps.com') return /^(?:9[0-9]{19,21}|[A-Z]{2}[0-9]{9}US)$/.test(number);
  if (house === 'fedex.com') return /^(?:[0-9]{12}|[0-9]{15})$/.test(number);
  return false;
}
export function hasArrived(r: Read, f: { fields: Fields }): boolean {
  const house = provenHouse(r);
  const { number, reference, threadId } = f.fields;
  const domain = f.fields.shop ?? f.fields.domain;
  if (house === null || !isDelivered(r) || (house !== domain && (!number || !carrierFor(house, number))))
    return false;
  const text = wordsOf(r);
  if (number !== undefined && holdsReference(text, number)) return true;
  if (factsOf(r.w.body.html).some((x) => x.number !== undefined && x.number.toUpperCase() === number))
    return true;
  if (house !== domain || number !== undefined) return false;
  return (reference !== undefined && holdsReference(text, reference)) || threadId === r.w.threadId;
}

/** A day elsewhere in the mail or the terms of an offer cannot make a notice definite. */
const OFFER =
  /\b(?:discount|coupon|promo(?:tion)?|voucher|offer|sale|deal|newsletter|unsubscribe from (?:our|this) newsletter|save \d+|could|might|may renew|if you|can renew|renew now|would|not renew|never renew|no longer|cancelled|canceled)\b/i;
function definiteDay(r: Read, list: 'renews' | 'expires'): boolean {
  const text = textOf(r);
  if (OFFER.test(text)) return false;
  const day = dayFor(r, null, list);
  if (!day || day <= r.today) return false;
  const quote = quoteFor(r, null, list);
  if (!says(list, quote) || oneDay(quote, r.day) !== day || quote.includes('?')) return false;
  if (list === 'expires') {
    // A deadline for an offer, a price or a temporary link says nothing about what the owner holds.
    const owned =
      says('identity', quote) ||
      says('card', quote) ||
      /\b(?:licen[cs]e|permit|insurance|policy|certificate|domain|membership|subscription|points|ticket|pass|warranty|contract|lease|coverage|registration)\b/i.test(
        quote,
      );
    return owned && !says('renews', quote) && !/\b(?:trial|price|discount|offer|link|code)\b/i.test(quote);
  }
  return (
    oneAmount(quote) !== null ||
    /\b(?:your|the)\s+(?!plan\b)(?:[\p{L}\p{N}-]+\s+){1,4}(?:plan|subscription|membership)\b/iu.test(quote)
  );
}

/** All that a mail of somebody who is proven to be who they say could tell of, as far as its facts stand there. */
export function fromSender(r: Read): Guess[] {
  const house = provenHouse(r);
  if (r.w.sent || r.w.away || house === null) return [];
  const text = textOf(r);
  const hasWord = isEnglish(text) && (['renews', 'expires', 'charged'] as const).some((x) => says(x, text));
  const delivery = parcel(r, house);
  const provenParcel =
    delivery !== null &&
    !OFFER.test(text) &&
    (factsOf(r.w.body.html).some((f) => f.type === 'ParcelDelivery' && !f.isDelivered) ||
      parcelsIn(text).length === 1);
  const all: Guess[] = [
    ...billsIn(r, house),
    ...(hasWord
      ? [
          {
            kind: 'renewal' as const,
            isSure: definiteDay(r, 'renews'),
            make: (s: string | null) => renewed(r, house, s),
          },
          {
            kind: 'expiry' as const,
            isSure: definiteDay(r, 'expires'),
            make: (s: string | null) => expiring(r, house, s),
          },
        ]
      : []),
    { kind: 'delivery', isSure: provenParcel, make: () => delivery },
  ];
  return all.filter((g) => g.make(null) !== null);
}
