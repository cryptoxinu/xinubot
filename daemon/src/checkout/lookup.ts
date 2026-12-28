import type { Account } from '../connections/types.ts';
import type { Action, LookedUp } from '../engine/types.ts';
import { clockTime, dayOf, ownerZone } from '../engine/zone.ts';
import { referenceIn } from '../errands/words.ts';
import { isOneSite } from '../browser/page/tab.ts';
import type { MailConnector } from '../connectors/mail/index.ts';
import { readBody } from '../connectors/mail/extract.ts';
import type { Head } from '../connectors/mail/types.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { totalText } from './cart.ts';
import { moneyOf, signsOf, sumsIn } from './money.ts';
import { type Purchase, move, purchaseOf } from './purchases.ts';
import { saysPlaced } from './said.ts';

export type MailToRead = Pick<MailConnector, 'accounts' | 'at'>;
export interface LookupParts {
  clock: Clock;
  store: () => Store;
  /** Null: no mailbox is connected. */
  mail: () => MailToRead | null;
  log: () => Logger;
}

/** A shop writes at once, or a few minutes later. */
const WAIT_MS = 10 * 60_000;
const AGAIN_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MOST_MAILS = 20;
const MOST_READ = 5;
/** The clock of a mail server can be a little behind. */
const APART_MS = 2 * 60_000;

/** What became of a purchase whose answer was lost. It only looks, and nothing is ever pressed again. */
export async function lookupPurchase(p: LookupParts, action: Action): Promise<LookedUp> {
  const bought = p.store().readTx((r) => purchaseOf(r, action.id));
  // The row stands before the card is asked for, and it says "sent" before the button is pressed.
  if (bought === null || ['reserved', 'filled', 'failed', 'released'].includes(bought.state))
    return 'not_applied';
  if (bought.state === 'paid') return paidWith(p, bought, bought.ref);
  const found = await confirmationOf(p, bought, action.space);
  if (found !== null) return paidWith(p, bought, found);
  const now = p.clock.now();
  if (now < bought.updatedAt + WAIT_MS)
    return { state: 'not_yet', until: Math.min(now + AGAIN_MS, bought.updatedAt + WAIT_MS) };
  const zone = p.store().readTx((r) => ownerZone(r));
  const at = URL.parse(bought.shop)?.host ?? 'the shop';
  return {
    state: 'unsure',
    text: `The order for ${totalText(bought)} was sent to ${at} and no answer came. No confirmation is in your mail either. Look at the shop or at your card before it is bought again. Looked last: ${clockTime(now, zone)}.`,
    no: 'not_done',
  };
}
const paidWith = (p: LookupParts, { id, shop, total, currency }: Purchase, ref: string | null): LookedUp => ({
  state: 'applied',
  ref: { shop, total: totalText({ total, currency }), ...(ref === null ? {} : { order: ref }) },
  keep: (t) => void move(t, id, 'paid', p.clock.now(), ref ?? undefined),
});

/**
 * The number of the order in a mail of the shop itself that names this very sum and says that the order is there. The
 * provider has to vouch for the sender, as anybody can write a name into a mail.
 */
async function confirmationOf(p: LookupParts, bought: Purchase, space: string): Promise<string | null> {
  const mail = p.mail();
  // Without a shop the owner has had its words forgotten.
  if (mail === null || bought.shop === '') return null;
  for (const a of mail.accounts(space)) {
    const found = await inMailbox(p, mail, a, bought).catch((e: unknown) => {
      p.log().error('checkout.lookup', e);
      return null;
    });
    if (found !== null) return found;
  }
  return null;
}
function inMailbox(p: LookupParts, mail: MailToRead, a: Account, bought: Purchase): Promise<string | null> {
  const since = bought.createdAt - APART_MS;
  const host = shopHost(bought.shop);
  const zone = p.store().readTx((r) => ownerZone(r));
  // A provider may count its days in another zone.
  const after = dayOf(since - DAY_MS, zone).name;
  return mail.at(a, async (b, c) => {
    const heads = await b.search(c, { from: host, after }, MOST_MAILS);
    for (const { id } of heads.filter((h) => isOfShop(h, host, since)).slice(0, MOST_READ)) {
      const whole = await b.message(c, id);
      if (!isOfShop(whole, host, since) || whole.body.cut) continue;
      const order = orderIn(`${whole.subject}\n${readBody(whole.body).text}`, bought);
      if (order !== null) return order;
    }
    return null;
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
  const order = ref !== null && text.includes(ref) ? ref : referenceIn(text);
  if (order === null || !saysPlaced(text)) return null;
  const signs = signsOf([text], shop);
  const isIt = sumsIn(text).some((s) => {
    const m = moneyOf(s, signs);
    return m?.minor === total && m.currency === currency;
  });
  return isIt ? order : null;
}
