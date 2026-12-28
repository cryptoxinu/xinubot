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

/**
 * Why the owner is asked although the card is on "Always", in the words of the card. Null: it is covered. `own`: the
 * reservation of this very purchase, which counts in the month already.
 */
export function whyAsked(r: Reader, { card, cart, hasOutsideText, isAgain }: ToPay, now: number, own = 0): string | null {
  const { limit } = card;
  if (card.choice !== 'always') return 'This card asks each time.';
  if (limit === undefined || card.hostWrap === null) return 'No limit is set for this card.';
  if (!card.isOwners) return 'You did not start this work yourself.';
  if (hasOutsideText) return 'Something from outside this shop was read in this work.';
  if (cart.repeats.length > 0) return 'It may be charged again.';
  if (cart.later.length > 0) return 'More may be due later.';
  if (cart.doubts.length > 0) return 'Something on the page could not be read for certain.';
  if (isAgain) return 'The same was bought there a short time ago.';
  if (!shopsOf(card).includes(cart.shop)) return 'This shop is not on the list of the card.';
  return overLimit(r, card.item, limit, cart, now, own);
}
function overLimit(r: Reader, item: string, limit: CardLimit, cart: Cart, now: number, own: number): string | null {
  if (limit.currency !== cart.currency) return `The limit of this card is in ${limit.currency}.`;
  if (limit.perPurchase === undefined && limit.perMonth === undefined) return 'No limit is set for this card.';
  if (limit.perPurchase !== undefined && cart.total > limit.perPurchase) return 'It is more than the limit for one purchase.';
  if (limit.perMonth !== undefined && spentInMonth(r, item, cart.currency, now) - own + cart.total > limit.perMonth)
    return 'With it the limit of this month would be passed.';
  return null;
}
