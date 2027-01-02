import { XinuError } from '../errors.ts';
import type { Prices } from '../models/types.ts';
import type { FirstCost } from '../scheduler/offer.ts';
import type { Store } from '../store/index.ts';
import type { PickModels } from './resolve-models.ts';

/** The prefix with its tools, while nobody has seen one of this bot go out. */
const PREFIX_BYTES = 48 * 1024;
const OUTPUT_TOKENS = 2000;
const LOOKED_AT = 20;

/** What the first request of a run that begins by itself can cost at worst, at the price in force (rule 22 of L19). */
export const firstCostOf =
  (p: { store: () => Store; pickModels: PickModels; prices: () => Prices }): FirstCost =>
  async ({ bot, space, role, bytes }) => {
    const { chain } = await p.pickModels(role, { bot, space, threadId: '' });
    // The shortest that went out lately is nearest to one with no talk before it.
    const seen = p.store().readTx((r) =>
      r
        .prepare(
          `SELECT min(n) AS n FROM (SELECT u.request_bytes AS n FROM usage u JOIN runs r ON r.id = u.run_id
             WHERE r.bot = ? AND u.request_bytes > 0 ORDER BY u.created_at DESC LIMIT ?)`,
        )
        .get([bot, LOOKED_AT]),
    )?.['n'];
    const u = {
      ...{ requestBytes: bytes + (typeof seen === 'number' ? seen : PREFIX_BYTES), ratio: null },
      maxOutputTokens: OUTPUT_TOKENS,
    };
    for (const ref of chain) {
      try {
        return p.prices().worstCase(ref, u).micro;
      } catch (e) {
        // The next one of the chain may have a price.
        if (!(e instanceof XinuError)) throw e;
      }
    }
    return null;
  };
