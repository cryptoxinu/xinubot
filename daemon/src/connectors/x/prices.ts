import { NO_PRICE, PriceBook } from '../../models/prices.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import { type Units, X_PRICE } from './table.ts';

/** When X's price page was read. The price book stops believing it after 180 days. */
const READ_AT = Date.UTC(2026, 11, 27);
/**
 * In micro-dollars, for one each. The page names no price for the upload of a picture, and does not say that its price for
 * a deletion means posts, so neither stands here: the owner enters it, or accepts "up to" (SEC-119).
 */
const UNITS: Units = {
  ...{ x_own_read: 1_000, x_read: 5_000, x_user_read: 10_000, x_media_note: 5_000 },
  ...{ x_post_create: 15_000, x_post_create_link: 200_000, x_reply_called: 10_000 },
};

/** Writes down what X bills. The same again changes nothing, and the owner's own price stands above it. */
export function noteXPrices(store: Store, clock: Clock): void {
  const book = new PriceBook(() => store, clock);
  store.tx((t) =>
    book.put(t, {
      ...{ ...NO_PRICE, ...X_PRICE, units: UNITS, source: 'catalogue' },
      ...{ validFrom: READ_AT, checkedAt: READ_AT },
    }),
  );
}

/** What X takes for a deletion at most, as the owner accepts it with their first yes to one (SEC-119). */
export const DELETION_UP_TO = 10_000;
/** Beside whatever else the owner has said of X's prices. */
export function acceptDeletion(t: Tx, store: () => Store, clock: Clock): void {
  const book = new PriceBook(store, clock);
  const { units = {}, upTo = [], ...before } = book.from('owner', X_PRICE) ?? {};
  book.put(t, {
    ...{ ...NO_PRICE, ...before, ...X_PRICE, source: 'owner', validFrom: clock.now() },
    units: { ...units, x_delete: DELETION_UP_TO },
    upTo: [...new Set([...upTo, 'x_delete' as const])],
  });
}
