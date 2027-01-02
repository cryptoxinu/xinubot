import { putNotice } from '../engine/health.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { Host } from '../host.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { type Store, type Tx, openOf } from '../store/index.ts';
import { metaOf, putMeta } from './health.ts';
import type { HomeKept } from './home.ts';
import { isKeptPlace } from './kept-places.ts';
import { MOST_HOSTS, MOST_SENT, MOST_TRIES, type PaceLimit, WayPace } from './pace.ts';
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
export function wayOut(h: Host, store: () => Store, pace: WayPace): MacProxy {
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
    issue: (space) => h.port('egressProxy').issueToMachine({ space, keeps, pace }),
    revoke: (id) => h.optional('egressProxy')?.revoke(id),
    knowsHome: () => h.optional('egressProxy')?.knowsHome() ?? Promise.resolve(false),
  };
}

const UNKNOWN_KEY = 'own_mac_home_unknown_since';
/** A day without the home's address is a day, also with a restart in between. */
export function homeKept(store: () => Store, clock: Clock): HomeKept {
  const read = (): number | null => {
    const since = Number(store().readTx((r) => metaOf(r, UNKNOWN_KEY)));
    return since > 0 ? since : null;
  };
  return {
    get unknownSince() {
      return read();
    },
    set unknownSince(at) {
      if (at !== read()) store().tx((t) => putMeta(t, clock, UNKNOWN_KEY, String(at ?? 0)));
    },
  };
}

const HELD_KEY = 'own_mac_way_held';
const HELD_CODE = 'own_mac_pace';
const count = (n: number): string => n.toLocaleString('en-US');
const DID: Readonly<Record<PaceLimit, string>> = {
  tries: `opened more than ${count(MOST_TRIES)} connections in one minute`,
  hosts: `called more than ${count(MOST_HOSTS)} different sites in one minute`,
  sent: `sent more than ${MOST_SENT / 1e9} GB in one hour`,
};
const heldText = (limit: PaceLimit): string =>
  `The bot's Mac ${DID[limit]}. No person does that in a browser, so its way to the internet is closed. Everything else goes on. Let it go on if you know why.`;

/**
 * What the guest may do in a time. When it was too much its way out stays closed, also after a restart, until the owner lets
 * it go on: with the button of the notice, or with a start at the Mac.
 */
export function wayPace(h: Host, store: () => Store): { pace: WayPace; letGoOn: (t: Tx) => void } {
  const pace = new WayPace({
    clock: h.clock,
    kept: {
      get isHeld() {
        return store().readTx((r) => metaOf(r, HELD_KEY) === '1');
      },
    },
    onOver(limit) {
      try {
        store().tx((t) => {
          putMeta(t, h.clock, HELD_KEY, '1');
          putNotice(t, { code: HELD_CODE, text: heldText(limit), actions: ['go_on'] });
        });
      } catch (error) {
        // It is closed all the same, as long as this daemon runs.
        h.log.error('desk.pace', error);
      }
    },
  });
  const letGoOn = (t: Tx): void => {
    putMeta(t, h.clock, HELD_KEY, '0');
    openOf(t).afterCommit.push(() => pace.goOn());
  };
  onNoticeAction(HELD_CODE, (t, _, action) => {
    if (action !== 'go_on') throw new XinuError('unsupported', 'this notice has no such button');
    letGoOn(t);
    return 'final';
  });
  return {
    pace,
    letGoOn(t) {
      if (!pace.isHeld) return;
      const open = t
        .prepare("SELECT id FROM cards WHERE json_extract(body, '$.code') = ? AND state = 'open'")
        .all([HELD_CODE]);
      for (const c of open) t.updateCard(String(c['id']), { state: 'resolved', resolvedBy: null });
      letGoOn(t);
    },
  };
}
