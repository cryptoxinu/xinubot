import { NO_PRICE, PriceBook } from '../../models/prices.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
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
