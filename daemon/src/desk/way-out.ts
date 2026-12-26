import { putNotice } from '../engine/health.ts';
import type { Host } from '../host.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { isKeptPlace } from './kept-places.ts';
import type { MacProxy } from './ports.ts';

const CODE = 'mac_kept_place';
const LINE = "Your bank and your mail open in the everyday browser, not in the bot's Mac.";
const DAY_MS = 24 * 60 * 60_000;

/** One line, and none while it is unanswered or on the same day. */
function tellOnce(t: Tx, clock: Clock): void {
  const there = t
    .prepare(
      `SELECT 1 FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ?
         AND (state = 'open' OR created_at > ?) LIMIT 1`,
    )
    .get([CODE, clock.now() - DAY_MS]);
  if (there === undefined) putNotice(t, { code: CODE, text: LINE });
}

/** The daemon's proxy as the guest's way out. While the web is not there, there is none. */
export function wayOut(h: Host, store: () => Store): MacProxy {
  const keeps = {
    has: (host: string): boolean => store().readTx((r) => isKeptPlace(r, host)),
    refused(): void {
      try {
        store().tx((t) => tellOnce(t, h.clock));
      } catch (error) {
        h.log.error('desk.kept_place', error);
      }
    },
  };
  return {
    get isUp() {
      return h.optional('egressProxy') !== null;
    },
    issue: (space) => h.port('egressProxy').issueToMachine({ space, keeps }),
    revoke: (id) => h.optional('egressProxy')?.revoke(id),
  };
}
