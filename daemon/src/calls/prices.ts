import { NO_PRICE, PriceBook, type PriceSet } from '../models/prices.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { VoiceMaker } from './voices/port.ts';

/** When these prices were read at the pages of the services. The price book stops believing them after 180 days. */
const READ_AT = Date.UTC(2026, 11, 28);

/**
 * Telnyx, in millionths of a dollar. A minute: 7,000 for calling out in the United States, which is more than for being
 * called, and 3,500 for the sound that goes both ways. A look-up: 2,500, and 2,000 for listening to the tone of a machine,
 * which each call has once.
 */
export const TELNYX: PriceSet = { ...NO_PRICE, units: { call_minute: 10_500, number_lookup: 4500 } };

/** Writes down what a line and the voices cost. The owner's own price stands above it. */
export function noteCallPrices(
  store: Store,
  clock: Clock,
  o: { line: { id: string; model: string }; voices: readonly VoiceMaker[] },
): void {
  const book = new PriceBook(() => store, clock);
  const all = [
    { provider: o.line.id, model: o.line.model, price: TELNYX },
    ...o.voices.flatMap((v) =>
      Object.entries(v.prices).map(([model, price]) => ({ provider: v.provider, model, price })),
    ),
  ];
  store.tx((t) => {
    for (const { provider, model, price } of all)
      book.put(t, {
        ...{ ...price, provider, model, source: 'catalogue', validFrom: READ_AT, checkedAt: READ_AT },
      });
  });
}
