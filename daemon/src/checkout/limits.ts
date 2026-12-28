import type { CardLimit } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { KeptCard } from '../vault/use/items.ts';
import type { Cart } from './cart.ts';
import { spentInMonth } from './purchases.ts';

/** The shops at which the owner lets this card pay without them. */
export const shopsOf = ({ limit, places }: Pick<KeptCard, 'limit' | 'places'>): string[] =>
  limit?.shops ?? places.flatMap((p) => (p.kind === 'site' ? [p.origin] : []));

export interface ToPay {
  card: KeptCard;
  cart: Cart;
  /** Something of this work was read at another place than this shop. */
  hasOutsideText: boolean;
  /** The same was bought there lately. */
  isAgain: boolean;
}

/** Why no "Always" ever covers this purchase, in the words of the card. Null: one can. */
export function whyOnce({ card, cart, hasOutsideText, isAgain }: ToPay): string | null {
  if (!card.isOwners) return 'You did not start this work yourself.';
  if (hasOutsideText) return 'Something from outside this shop was read in this work.';
  if (cart.repeats.length > 0) return 'It may be charged again.';
  if (cart.later.length > 0) return 'More may be due later.';
  if (cart.doubts.length > 0) return 'Something on the page could not be read for certain.';
  return isAgain ? 'The same was bought there a short time ago.' : null;
}
/**
 * Why the owner is asked although the card is on "Always". Null: it is covered. `own`: the reservation of this very
 * purchase, which counts in the month already.
 */
export function whyAsked(r: Reader, pay: ToPay, now: number, own = 0): string | null {
  const { card, cart } = pay;
  if (card.choice !== 'always') return 'This card asks each time.';
  if (card.hostWrap === null) return 'Your Mac does not have what you signed for this card.';
  const once = whyOnce(pay);
  if (once !== null) return once;
  if (!shopsOf(card).includes(cart.shop)) return 'This shop is not on the list of the card.';
  return card.limit === undefined ? null : overLimit(r, card.item, card.limit, cart, now, own);
}
function overLimit(
  r: Reader,
  item: string,
  limit: CardLimit,
  cart: Cart,
  now: number,
  own: number,
): string | null {
  const { perPurchase, perMonth, currency } = limit;
  // The owner has signed for any amount.
  if (perPurchase === undefined && perMonth === undefined) return null;
  if (currency !== cart.currency) return `The limit of this card is in ${currency}.`;
  if (perPurchase !== undefined && cart.total > perPurchase)
    return 'It is more than the limit for one purchase.';
  if (perMonth !== undefined && spentInMonth(r, item, cart.currency, now) - own + cart.total > perMonth)
    return 'With it the limit of this month would be passed.';
  return null;
}
