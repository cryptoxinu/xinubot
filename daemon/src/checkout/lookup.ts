import { withDeadline } from '../clock.ts';
import type { Account } from '../connections/types.ts';
import type { Action, LookedUp } from '../engine/types.ts';
import { clockTime, dayOf, ownerZone } from '../engine/zone.ts';
import { isOneSite } from '../browser/page/tab.ts';
import type { MailConnector } from '../connectors/mail/index.ts';
import { readBody } from '../connectors/mail/extract.ts';
import type { Head } from '../connectors/mail/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { totalText } from './cart.ts';
import { matchesTotal, numbersIn, orderAmong } from './orders.ts';
import { type Purchase, move, othersAt, purchaseOf } from './purchases.ts';
import { saysPlaced } from './said.ts';
import type { Till } from './till.ts';

export type MailToRead = Pick<MailConnector, 'accounts' | 'at'>;
export interface LookupParts {
  clock: Clock;
  store: () => Store;
  /** Null: no mailbox is connected. */
  mail: () => MailToRead | null;
  till: Pick<Till, 'orders'>;
  /** What the page of orders said the last time, by the purchase. It is not opened each minute. */
  looked: Map<string, { at: number; said: string }>;
  log: () => Logger;
}

/** A shop writes at once, or a few minutes later. */
const WAIT_MS = 10 * 60_000;
const AGAIN_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const ORDERS_MS = 2 * 60_000;
const ORDERS_AGAIN_MS = 4 * 60_000;
const MOST_MAILS = 20;
const MOST_READ = 5;

/** What became of a purchase whose answer was lost. It only looks, and nothing is ever pressed again. */
export async function lookupPurchase(p: LookupParts, action: Action): Promise<LookedUp> {
  const bought = p.store().readTx((r) => purchaseOf(r, action.id));
  // The row stands before the card is asked for, and it says "sent" before the button is pressed.
  if (bought === null || ['reserved', 'filled', 'failed', 'released'].includes(bought.state))
    return 'not_applied';
  if (bought.state === 'paid') return paidWith(p, bought, bought.ref);
  const found = await confirmationOf(p, bought, action.space);
  if (typeof found === 'string') return paidWith(p, bought, found);
  const { ref, said } =
    found === false
      ? { ref: undefined, said: 'The mail does not identify a single order.' }
      : await onOrders(p, bought, action.space);
  if (ref !== undefined) return paidWith(p, bought, ref);
  const now = p.clock.now();
  if (now < bought.updatedAt + WAIT_MS)
    return { state: 'not_yet', until: Math.min(now + AGAIN_MS, bought.updatedAt + WAIT_MS) };
  const zone = p.store().readTx((r) => ownerZone(r));
  return {
    state: 'unsure',
    text: `The order for ${totalText(bought)} was sent to ${hostOf(bought)} and no answer came. ${p.mail() === null || found === false ? '' : 'No clear confirmation is in your mail. '}${said} Look there or at your card before it is bought again. Looked last: ${clockTime(now, zone)}.`,
    no: 'not_done',
  };
}
const hostOf = ({ shop }: Purchase): string => URL.parse(shop)?.host ?? 'the shop';

/**
 * The shop's own page of orders. That the order is there settles it. That it is not there settles nothing, as a shop can
 * be slow or keep it elsewhere: the owner reads what was seen and says so.
 */
async function onOrders(
  p: LookupParts,
  bought: Purchase,
  space: string,
): Promise<{ ref?: string; said: string }> {
  const at = hostOf(bought);
  const { account } = bought;
  if (account === null || bought.shop === '')
    return { said: `Nobody was signed in at ${at}, so there is no list of orders to look at.` };
  const before = p.looked.get(bought.id);
  if (before !== undefined && p.clock.now() - before.at < ORDERS_AGAIN_MS) return { said: before.said };
  const seen = await lookThere(p, bought, account, space);
  if (seen.ref !== undefined) p.looked.delete(bought.id);
  else p.looked.set(bought.id, { at: p.clock.now(), said: seen.said });
  return seen;
}
async function lookThere(
  p: LookupParts,
  bought: Purchase,
  account: string,
  space: string,
): Promise<{ ref?: string; said: string }> {
  const at = hostOf(bought);
  const late = new AbortController();
  const page = await withDeadline(
    p.clock,
    ORDERS_MS,
    p.till.orders({ account, space, signal: late.signal }),
    () => {
      const why = new XinuError('timeout', 'the page of orders did not open in time');
      late.abort(why);
      return why;
    },
  ).catch((e: unknown) => {
    p.log().error('checkout.orders', e);
    return { why: 'busy' as const };
  });
  if ('why' in page) return { said: NOT_SEEN[page.why](at) };
  const seen = p.store().readTx((r) =>
    orderAmong(page.lines, bought, {
      ...{ zone: ownerZone(r), isCut: page.isCut },
      ...othersAt(r, bought, 2 * DAY_MS),
    }),
  );
  if (seen.state === 'order') return { ref: seen.ref, said: '' };
  return {
    said:
      seen.state === 'absent'
        ? `Your orders at ${at} do not show it so far.`
        : `Your orders at ${at} do not say clearly whether it is there.`,
  };
}
const NOT_SEEN = {
  signed_out: (at: string) => `Nobody is signed in at ${at} now, so your orders there were not looked at.`,
  none: (at: string) => `No page of your orders was found at ${at}.`,
  busy: (at: string) => `Your orders at ${at} could not be opened just now.`,
};
const paidWith = (p: LookupParts, { id, shop, total, currency }: Purchase, ref: string | null): LookedUp => ({
  state: 'applied',
  ref: { shop, total: totalText({ total, currency }), ...(ref === null ? {} : { order: ref }) },
  keep: (t) => void move(t, id, 'paid', p.clock.now(), ref ?? undefined),
});

/**
 * The number of the order in a mail of the shop itself that names this very sum and says that the order is there. The
 * provider has to vouch for the sender, as anybody can write a name into a mail.
 */
async function confirmationOf(
  p: LookupParts,
  bought: Purchase,
  space: string,
): Promise<string | null | false> {
  const mail = p.mail();
  // Without a shop the owner has had its words forgotten.
  if (mail === null || bought.shop === '') return null;
  const orders = new Set<string>();
  try {
    for (const a of mail.accounts(space)) {
      const found = await inMailbox(p, mail, a, bought);
      if (found === null) return null;
      for (const ref of found) orders.add(ref);
    }
  } catch (e) {
    p.log().error('checkout.lookup', e);
    return null;
  }
  const [order] = orders;
  if (order === undefined) return null;
  const { others, hasTwin } = p.store().readTx((r) => othersAt(r, bought, 2 * DAY_MS));
  if (orders.size !== 1 || others.has(order) || (hasTwin && bought.ref === null)) return false;
  return order;
}
function inMailbox(p: LookupParts, mail: MailToRead, a: Account, bought: Purchase): Promise<string[] | null> {
  const since = bought.createdAt;
  const until = Math.min(p.clock.now(), bought.updatedAt + WAIT_MS);
  const host = shopHost(bought.shop);
  const zone = p.store().readTx((r) => ownerZone(r));
  // A provider may count its days in another zone.
  const after = dayOf(since - DAY_MS, zone).name;
  return mail.at(a, async (b, c) => {
    const heads = await b.search(c, { from: host, after }, MOST_MAILS);
    const choices = heads.filter((h) => isOfShop(h, host, since) && h.date <= until);
    if (heads.length >= MOST_MAILS || choices.length > MOST_READ) return null;
    const orders: string[] = [];
    for (const { id } of choices) {
      const whole = await b.message(c, id);
      if (!isOfShop(whole, host, since) || whole.date > until || whole.body.cut) return null;
      const order = orderIn(`${whole.subject}\n${readBody(whole.body).text}`, bought);
      if (order !== null) orders.push(order);
    }
    return orders;
  });
}
const isOfShop = (h: Head, host: string, since: number): boolean => {
  const domain = /@([^@\s]+)$/.exec(h.from?.handle.value ?? '')?.[1]?.toLowerCase();
  return (
    domain !== undefined &&
    isOneSite(domain, host) &&
    h.authenticated === 'pass' &&
    h.date >= since &&
    !h.sent &&
    !h.draft &&
    !h.spam
  );
};
/** Its mails come from `shop.example` also where one pays at `checkout.shop.example`. */
const shopHost = (shop: string): string =>
  (URL.parse(shop)?.hostname ?? '').replace(
    /^(?:www|shop|store|checkout|pay|secure|order|buy)\.(?=[^.]+\.)/,
    '',
  );

/** Null unless it says that the order is there, with its number and this very sum. */
export function orderIn(
  text: string,
  { total, currency, shop, ref }: Pick<Purchase, 'total' | 'currency' | 'shop' | 'ref'>,
): string | null {
  const [order, ...more] = numbersIn(text);
  if (order === undefined || more.length > 0 || (ref !== null && order !== ref) || !saysPlaced(text))
    return null;
  return matchesTotal(text, { total, currency, shop }) ? order : null;
}
