import type { Clock } from '../ports.ts';
import { NO_PRICE, PriceBook, type PriceSet } from '../models/prices.ts';
import type { Store } from '../store/index.ts';
import { searchName } from './providers/model.ts';
import { X_MODEL, X_SEARCH } from './providers/xai.ts';

/** When these prices were read at the pages of the vendors. The price book stops believing them after 180 days. */
const READ_AT = Date.UTC(2026, 11, 23);
const search = (micro: number): PriceSet => ({ ...NO_PRICE, units: { search_call: micro } });
const DOLLAR = 1_000_000;

const PRICES: readonly { provider: string; model: string; price: PriceSet }[] = [
  { provider: 'exa', model: 'search', price: search(7_000) },
  { provider: searchName('anthropic'), model: 'search', price: search(10_000) },
  { provider: searchName('openai'), model: 'search', price: search(10_000) },
  {
    ...{ provider: X_SEARCH, model: X_MODEL },
    price: {
      ...NO_PRICE,
      ...{ input: 2 * DOLLAR, cached: DOLLAR / 2, output: 6 * DOLLAR, units: { x_post: 5_000 } },
      steps: [
        {
          ...{ above: 200_000, input: 4 * DOLLAR, cached: DOLLAR, output: 12 * DOLLAR },
          ...{ write: null, writeLong: null },
        },
      ],
    },
  },
];

/** Writes down what the search services cost. The same again changes nothing, and the owner's own price stands above it. */
export function noteSearchPrices(store: Store, clock: Clock): void {
  const book = new PriceBook(() => store, clock);
  store.tx((t) => {
    for (const { provider, model, price } of PRICES)
      book.put(t, {
        ...{ ...price, provider, model, source: 'catalogue', validFrom: READ_AT, checkedAt: READ_AT },
      });
  });
}
