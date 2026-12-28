import { peopleOf } from '../../connectors/mail/people.ts';
import type { MailMessage, Whole } from '../../connectors/mail/types.ts';
import { isShared, registrable } from '../../trackers/domains.ts';
import { daysIn, oneDay } from '../days.ts';
import {
  LINK,
  MOST_QUOTE,
  amountsIn,
  holdsReference,
  isEnglish,
  isQuestion,
  linesOf,
  oneAmount,
  ownPart,
  parcelsIn,
  referenceIn,
  says,
} from '../text.ts';
import type { Amount, Candidate, Fields } from '../types.ts';
import { MORNING, clockAt, dayWords, plusDays, plusWorkingDays } from '../words.ts';
import { type OrderFacts, factsOf } from './order-facts.ts';

// What code sees in one mail. Each rule needs everything it names, and where one of them is missing or said in two ways there
// is no find (R-433): a bill for the wrong day costs more than one that nobody was told of.

const DAY = 24 * 60 * 60_000;

/** One mail as the look has read it, with what only the daemon knows of its sender. */
export interface Read {
  w: Whole;
  /** The same without secrets. */
  m: MailMessage;
  space: string;
  accountId: string;
  own: readonly string[];
  now: number;
  zone: string;
  /** The day on which it was written, for the owner, and the one that it is now. */
  day: string;
  today: string;
  labels: Candidate['labels'];
  /** The owner has written to this address. */
  isKnown: (handle: string) => boolean;
  /** There was a mail from this domain before this one. */
  wasBefore: boolean;
  /** How long the owner takes to answer them, where that is known. */
  takes?: number;
}

const nameOf = ({ w, m }: Read): string =>
  w.from?.name ?? w.from?.handle.value ?? /^[^<]*/.exec(m.from)?.[0].trim() ?? '';
const firstName = (name: string): string => name.split(',')[0]?.trim() ?? name;
const cut = (s: string, most: number): string =>
  s.length <= most ? s : `${s.slice(0, most - 1).trimEnd()}…`;
/** What was written in it, sentence by sentence, or nothing for a language that the lists do not know. */
export const sentencesFor = (r: Read): string[] => {
  const own = ownPart(r.m.text);
  return isEnglish(own) ? linesOf(own).filter((s) => s.length <= 2 * MOST_QUOTE) : [];
};
export const isPast = (r: Read, day: string): boolean => clockAt(plusDays(day, 1), 0, r.zone) <= r.now;

function made(
  r: Read,
  c: Pick<Candidate, 'kind' | 'key' | 'alike' | 'title' | 'why' | 'fields' | 'endsAt'> &
    Partial<Pick<Candidate, 'quote' | 'clock' | 'showsAt' | 'readBy'>>,
): Candidate {
  const { threadId, id: messageId } = r.w;
  return {
    ...c,
    title: cut(c.title, 200),
    // The owner sees whose reading it is: a list of words does not take one kind for another, and a model can.
    ...(c.readBy === undefined ? {} : { why: `${c.why} Read by the model.` }),
    ...(c.quote === undefined ? {} : { quote: cut(c.quote, MOST_QUOTE) }),
    ...{ space: r.space, showsAt: c.showsAt ?? r.now, accountId: r.accountId, labels: r.labels },
    fields: { threadId, messageId, askedAt: r.w.date, ...c.fields },
    from: [
      {
        ...{ kind: 'mail', label: cut(`${r.w.sent ? 'You' : nameOf(r)}: ${r.m.subject}`, 200) },
        ...{ accountId: r.accountId, threadId, messageId },
      },
    ],
  };
}

const FEW = 3;
const FEW_READERS = 5;
/** Whom an own mail went to, when these are so few that each of them is meant. */
export function meant(r: Read): { handle: string; name: string }[] {
  const all = peopleOf(r.w, r.own);
  return all.length === 0 || all.length > FEW
    ? []
    : all.map((p) => ({ handle: p.handle, name: p.name ?? p.handle }));
}
const namesOf = (all: readonly { name: string }[]): string => all.map((p) => firstName(p.name)).join(', ');

/** "I'll send you the plan by Friday": the owner's own words, to somebody, with a verb of doing and no "if". */
export function promisesIn(r: Read): Candidate[] {
  if (!r.w.sent || r.w.automatic) return [];
  const to = meant(r);
  const [first] = to;
  if (first === undefined) return [];
  const found = sentencesFor(r).filter(
    (s) => says('commit', s) && says('commit_verb', s) && !says('commit_unsure', s) && !isQuestion(s),
  );
  return found.slice(0, 2).map((s) => {
    const said = oneDay(s, r.day);
    const day = said ?? plusWorkingDays(r.day, 3);
    return promised(r, { quote: s, day, isSaid: said !== null, to });
  });
}
export function promised(
  r: Read,
  {
    quote,
    day,
    isSaid,
    to,
    readBy,
  }: {
    quote: string;
    day: string;
    isSaid: boolean;
    to: { handle: string; name: string }[];
    readBy?: 'model';
  },
): Candidate {
  const clock = clockAt(day, MORNING, r.zone);
  return made(r, {
    ...{
      kind: 'promise',
      key: `${r.accountId}:${r.w.id}:${quote}`,
      alike: to
        .map((p) => p.handle)
        .sort()
        .join(),
    },
    title: `You told ${namesOf(to)}: ${cut(quote, 120)}`,
    why: isSaid
      ? `You wrote this on ${dayWords(r.day, r.today)}, for ${dayWords(day, r.today)}.`
      : `You wrote this on ${dayWords(r.day, r.today)}, and named no day.`,
    ...{
      quote,
      clock,
      endsAt: clock + 14 * DAY,
      fields: { who: namesOf(to), handle: to[0]?.handle ?? '', day },
    },
    ...(readBy === undefined ? {} : { readBy }),
  });
}

/** A question of the owner's own that nobody has answered. Shown after three working days. */
export function questionsOut(r: Read): Candidate[] {
  if (!r.w.sent || r.w.automatic) return [];
  const to = meant(r);
  const asked =
    sentencesFor(r).find(isQuestion) ?? (isEnglish(ownPart(r.m.text)) ? undefined : questionIn(r));
  return to.length === 0 || asked === undefined ? [] : [unanswered(r, asked, to)];
}
const questionIn = (r: Read): string | undefined => linesOf(ownPart(r.m.text)).find(isQuestion);
export const unanswered = (r: Read, quote: string, to: { handle: string; name: string }[]): Candidate => {
  const showsAt = clockAt(plusWorkingDays(r.day, 3), MORNING, r.zone);
  return made(r, {
    ...{
      kind: 'no_answer',
      key: `${r.accountId}:${r.w.id}`,
      alike: to
        .map((p) => p.handle)
        .sort()
        .join(),
    },
    title: `No answer from ${namesOf(to)} yet: ${cut(quote, 120)}`,
    why: `You asked on ${dayWords(r.day, r.today)}, and nothing came back in that conversation.`,
    ...{
      quote,
      showsAt,
      endsAt: showsAt + 21 * DAY,
      fields: { who: namesOf(to), handle: to[0]?.handle ?? '' },
    },
  });
};

/** Somebody whom the owner knows asks them for something. Shown when the owner usually would have answered by then. */
export function waitsForYou(r: Read): Candidate[] {
  const { w } = r;
  const from = w.from?.handle.value;
  if (w.sent || w.automatic || w.away || from === undefined || r.own.includes(from) || !r.isKnown(from))
    return [];
  if (w.to.length + w.cc.length > FEW_READERS || !w.to.some((p) => r.own.includes(p.handle.value))) return [];
  const own = ownPart(r.m.text);
  const all = isEnglish(own) ? sentencesFor(r) : linesOf(own);
  if (all.some((s) => says('request_none', s))) return [];
  const asked = all.find((s) => isQuestion(s) || (isEnglish(own) && says('request', s)));
  return asked === undefined ? [] : [waiting(r, asked)];
}
export function waiting(r: Read, quote: string, readBy?: 'model'): Candidate {
  const who = firstName(nameOf(r));
  const showsAt =
    r.takes === undefined
      ? clockAt(plusWorkingDays(r.day, 2), MORNING, r.zone)
      : r.w.date + Math.min(5 * DAY, Math.max(DAY, 2 * r.takes));
  const usual =
    r.takes === undefined ? '' : ` You usually answer within ${Math.max(1, Math.round(r.takes / DAY))} days.`;
  return made(r, {
    ...{ kind: 'waits_for_you', key: `${r.accountId}:${r.w.id}`, alike: r.w.from?.handle.value ?? '' },
    title: `${who} waits for your answer: ${cut(quote, 120)}`,
    why: `${who} asked on ${dayWords(r.day, r.today)}, and you have not written back.${usual}`,
    ...{ quote, showsAt, endsAt: showsAt + 21 * DAY },
    fields: { who, handle: r.w.from?.handle.value ?? '' },
    ...(readBy === undefined ? {} : { readBy }),
  });
}

/** The name that somebody has registered for themselves: null where anybody gets an address. */
export function ownDomain(host: string): string | null {
  const own = registrable(host);
  return own === null || isShared(own) ? null : own;
}
/** The domain of a sender who is proven to be who they say, and who has a name of their own. */
export const provenDomain = ({ w }: Read): string | null =>
  w.from === null || w.authenticated !== 'pass'
    ? null
    : ownDomain(w.from.handle.value.split('@').at(-1) ?? '');
const isStranger = (r: Read): { isStranger?: true } =>
  r.isKnown(r.w.from?.handle.value ?? '') || r.wasBefore ? {} : { isStranger: true };

export interface Due {
  day: string;
  amount: Amount;
  reference: string | null;
  quote?: string;
}
/** A day and an amount that are said to be due, both once, by somebody who has written before. */
export function billIn(r: Read): Candidate[] {
  const domain = provenDomain(r);
  if (r.w.sent || r.w.away || domain === null || !r.wasBefore) return [];
  const due = dueOf(r);
  return due === null || isPast(r, due.day) ? [] : [billed(r, domain, due)];
}
export function billed(r: Read, domain: string, d: Due, readBy?: 'model'): Candidate {
  const who = firstName(nameOf(r));
  const clock = clockAt(d.day, MORNING, r.zone);
  const reference = d.reference === null ? {} : { reference: d.reference };
  return made(r, {
    ...{
      kind: 'bill',
      key: `${domain}:${d.reference ?? `${d.amount.minor}${d.amount.currency}:${d.day}`}`,
      alike: domain,
    },
    title: `Pay ${d.amount.text} to ${who} by ${dayWords(d.day, r.today)}`,
    why: `A mail of ${dayWords(r.day, r.today)} says so${d.reference === null ? '' : `, reference ${d.reference}`}. I pay nothing myself.`,
    ...(d.quote === undefined ? {} : { quote: d.quote }),
    ...{ clock, endsAt: clock + 14 * DAY },
    fields: { who, domain, day: d.day, amount: d.amount, ...reference },
    ...(readBy === undefined ? {} : { readBy }),
  });
}
function dueOf(r: Read): Due | null {
  const said = factsOf(r.w.body.html).find((f) => f.type === 'Invoice');
  if (said !== undefined) return invoiced(said, r);
  const text = `${r.m.subject}\n${ownPart(r.m.text)}`;
  if (!isEnglish(text) || says('due_none', text) || says('paid', text)) return null;
  const lines = linesOf(text);
  const near = lines.flatMap((s, n) =>
    says('due', s) ? [s, ...(daysIn(s, r.day).length === 0 ? [lines[n + 1] ?? ''] : [])] : [],
  );
  const day = oneDay(near.join('\n'), r.day);
  const totals = lines.filter((s) => says('total', s) || says('due', s)).join('\n');
  const amount = oneAmount(totals) ?? (amountsIn(totals).length === 0 ? oneAmount(text) : null);
  const quote = near.find((s) => daysIn(s, r.day).length > 0);
  if (day === null || amount === null) return null;
  return { day, amount, reference: referenceIn(text, r.day), ...(quote === undefined ? {} : { quote }) };
}
function invoiced(f: OrderFacts, r: Read): Due | null {
  if (f.isPaid || f.day === undefined || f.amount === undefined) return null;
  return { day: f.day, amount: f.amount, reference: f.reference ?? referenceIn(r.m.subject, r.day) };
}
/** Whether a mail of the same sender tells that this bill was paid: by its number, or else by its amount and a word for it. */
export function isReceiptOf(r: Read, f: { fields: Fields }): boolean {
  const { domain, reference, amount } = f.fields;
  if (domain === undefined || provenDomain(r) !== domain) return false;
  const text = `${r.m.subject}\n${ownPart(r.m.text)}`;
  const names = reference !== undefined && holdsReference(text, reference);
  if (!isEnglish(text)) return names && !daysIn(text, r.day).some((x) => x.day > r.day);
  if (!says('paid', text) || (says('due', text) && !says('paid', r.m.subject))) return false;
  // Another number is another bill, though it costs the same.
  const other = referenceIn(text, r.day);
  if (reference !== undefined && other !== null) return names;
  return names || amountsIn(text).some((x) => x.minor === amount?.minor && x.currency === amount.currency);
}

const LEAD_DAYS = 7;
/** Something goes on by itself, and costs again, from a day that is said. */
export function renewalIn(r: Read): Candidate[] {
  const domain = provenDomain(r);
  if (r.w.sent || r.w.away || domain === null || !r.wasBefore) return [];
  const quote = sentencesFor(r).find(
    (s) => says('renews', s) && !says('renews_none', s) && oneDay(s, r.day) !== null,
  );
  const day = quote === undefined ? null : oneDay(quote, r.day);
  if (quote === undefined || day === null || isPast(r, day)) return [];
  const amount = oneAmount(quote) ?? oneAmount(r.m.text);
  return [
    renewed(r, { domain, quote, day, amount, yearly: /\b(?:annual|annually|yearly|year)\b/i.test(r.m.text) }),
  ];
}
export function renewed(
  r: Read,
  o: { domain: string; quote: string; day: string; amount: Amount | null; yearly: boolean; readBy?: 'model' },
): Candidate {
  const who = firstName(nameOf(r));
  const clock = clockAt(o.day, MORNING, r.zone);
  return made(r, {
    ...{ kind: 'renewal', key: `${o.domain}:${o.day}`, alike: o.domain, quote: o.quote, clock },
    title: `${who} renews on ${dayWords(o.day, r.today)}${o.amount === null ? '' : ` for ${o.amount.text}`}`,
    why: `A mail of ${dayWords(r.day, r.today)} says so. I cancel nothing myself.`,
    ...{
      showsAt: Math.max(r.now, clockAt(plusDays(o.day, -LEAD_DAYS), MORNING, r.zone)),
      endsAt: clock + DAY,
    },
    fields: {
      ...{ who, domain: o.domain, day: o.day },
      ...(o.amount === null ? {} : { amount: o.amount }),
      ...(o.yearly ? { yearly: true } : {}),
    },
    ...(o.readBy === undefined ? {} : { readBy: o.readBy }),
  });
}
export const isCancelled = (r: Read, f: { fields: Fields }): boolean =>
  f.fields.domain !== undefined &&
  provenDomain(r) === f.fields.domain &&
  isEnglish(r.m.text) &&
  says('cancelled', r.m.text);

/** A parcel by what the sender says for programs, or by a number whose check digit holds. */
export function parcelsOf(r: Read): Candidate[] {
  if (r.w.sent || r.w.away || !r.w.automatic) return [];
  const domain = provenDomain(r);
  if (domain === null || isDelivered(r)) return [];
  const text = `${r.m.subject}\n${ownPart(r.m.text)}`;
  const said = factsOf(r.w.body.html).find((f) => f.type === 'ParcelDelivery');
  const [number, ...more] = said?.number === undefined ? parcelsIn(text) : [said.number];
  if (number === undefined || more.length > 0) return [];
  const arrives = isEnglish(text)
    ? linesOf(text)
        .filter((s) => says('arrives', s))
        .join('\n')
    : '';
  const day = said?.day ?? (arrives === '' ? null : oneDay(arrives, r.day));
  const who = firstName(nameOf(r));
  const clock = day === null ? undefined : clockAt(day, MORNING, r.zone);
  if (day !== null && isPast(r, day)) return [];
  return [
    made(r, {
      ...{ kind: 'delivery', key: number.toUpperCase(), alike: domain },
      title: `${said?.what ?? `A parcel from ${who}`}${day === null ? ' is on its way' : ` comes on ${dayWords(day, r.today)}`}`,
      why: `A mail of ${dayWords(r.day, r.today)} says so. Its number is ${number}.`,
      ...(clock === undefined ? {} : { clock }),
      endsAt: (clock ?? r.now) + (day === null ? 14 : 5) * DAY,
      fields: {
        who,
        domain,
        number: number.toUpperCase(),
        ...(day === null ? {} : { day }),
        ...isStranger(r),
      },
    }),
  ];
}
const isDelivered = (r: Read): boolean => {
  if (factsOf(r.w.body.html).some((f) => f.type === 'ParcelDelivery' && f.isDelivered)) return true;
  const text = `${r.m.subject}\n${ownPart(r.m.text)}`;
  return isEnglish(text) && says('delivered', text) && !says('delivered_none', text);
};
export const hasArrived = (r: Read, f: { fields: Fields }): boolean =>
  f.fields.number !== undefined &&
  provenDomain(r) !== null &&
  isDelivered(r) &&
  (holdsReference(`${r.m.subject}\n${r.m.text}`, f.fields.number) ||
    factsOf(r.w.body.html).some((x) => x.number?.toUpperCase() === f.fields.number));

const EXPIRY_LEAD = 14;
const PAPER_LEAD = { card: 30, identity: 210 } as const;
/** Something of the owner's runs out: a passport, a card, a licence, and no offer and no link. */
export function expiryIn(r: Read): Candidate[] {
  const domain = provenDomain(r);
  if (r.w.sent || r.w.away || domain === null || !r.wasBefore) return [];
  const quote = sentencesFor(r).find(
    (s) => says('expires', s) && !says('expires_none', s) && !LINK.test(s) && oneDay(s, r.day) !== null,
  );
  const day = quote === undefined ? null : oneDay(quote, r.day);
  if (quote === undefined || day === null || isPast(r, day) || says('expires_none', r.m.subject)) return [];
  return [expiring(r, { domain, quote, day })];
}
export function expiring(
  r: Read,
  o: { domain: string; quote: string; day: string; readBy?: 'model' },
): Candidate {
  const who = firstName(nameOf(r));
  const paper = says('identity', o.quote) ? 'identity' : says('card', o.quote) ? 'card' : undefined;
  const clock = clockAt(o.day, MORNING, r.zone);
  const lead = paper === undefined ? EXPIRY_LEAD : PAPER_LEAD[paper];
  return made(r, {
    ...{ kind: 'expiry', key: `${o.domain}:${o.day}`, alike: o.domain, quote: o.quote, clock },
    title: `Runs out on ${dayWords(o.day, r.today)}: ${cut(o.quote, 120)}`,
    why: `${who} wrote this on ${dayWords(r.day, r.today)}.`,
    ...{
      showsAt: Math.max(r.now, clockAt(plusDays(o.day, -lead), MORNING, r.zone)),
      endsAt: clock + 7 * DAY,
    },
    fields: {
      who,
      domain: o.domain,
      day: o.day,
      ...(paper === undefined ? {} : { paper }),
      ...isStranger(r),
    },
    ...(o.readBy === undefined ? {} : { readBy: o.readBy }),
  });
}

/** Everything that one mail gives. */
export const foundIn = (r: Read): Candidate[] => {
  const bills = billIn(r);
  return [
    ...promisesIn(r),
    ...questionsOut(r),
    ...waitsForYou(r),
    ...bills,
    // One mail that says both is a bill, and not two things.
    ...(bills.length > 0 ? [] : renewalIn(r)),
    ...parcelsOf(r),
    ...(bills.length > 0 ? [] : expiryIn(r)),
  ];
};
/** Whether what somebody sent counts only when they have sent something before. */
export const asksForBefore = (w: Whole, m: MailMessage): boolean => {
  const text = `${m.subject}\n${m.text}`;
  return !w.sent && (!isEnglish(text) || ['due', 'renews', 'expires'].some((x) => says(x as 'due', text)));
};
