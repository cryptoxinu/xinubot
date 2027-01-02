import type { Account } from '../../../connections/types.ts';
import { type Reader, epochOf, readRun } from '../../../engine/rows.ts';
import type { Store, Tx } from '../../../store/index.ts';
import type { DigestGap } from '../../../tools/cards/digest.ts';
import { accountsOf } from '../../shared/account-work.ts';
import { TELEGRAM } from '../account.ts';
import { note, noteOf, tellSetAside } from '../notices.ts';
import { wasOffline } from '../words.ts';
import { withholdAll } from './store.ts';

const PLACE = 'telegram.updates';
const GAPS = 'telegram.gaps';
const HOUR = 60 * 60_000;
/** So long the service keeps what nobody has fetched. */
const KEPT_MS = 24 * HOUR;
const MOST_GAPS = 20;

/** Where the updates of one bot go on. */
export interface Place {
  /** The first that nobody has dealt with. Null: whatever waits, as the service knows of all before it. */
  next: number | null;
  /** When the service was last asked with success. */
  at: number;
  /** Of the store: after a restore this place is one of before. */
  epoch: number;
}
interface Gap {
  from: number;
  to: number;
}

export const placeOf = (r: Reader, account: string): Place | null => noteOf<Place>(r, account, PLACE);
export const setPlace = (t: Tx, account: string, next: number | null, now: number): void =>
  note(t, account, PLACE, { next, at: now, epoch: epochOf(t) }, now);

/**
 * From where the next question goes on. After a day without one the service has dropped what waited, and after a week it can
 * begin to count anew, so that an old place would hide everything.
 */
export const askedFrom = (place: Place | null, now: number): number | null =>
  place === null || now - place.at > KEPT_MS ? null : place.next;

/** Since when updates may be missing. Null: none are. */
function missedSince(r: Reader, account: string, now: number): number | null {
  const place = placeOf(r, account);
  if (place !== null && place.epoch === epochOf(r) && now - place.at <= KEPT_MS) return null;
  if (place !== null) return place.at;
  const row = r
    .prepare('SELECT max(created_at) AS at FROM telegram_messages WHERE account_id = ?')
    .get([account]);
  return row === undefined || row['at'] === null ? null : Number(row['at']);
}
/**
 * Whether what is kept may tell more than the owner allows by now: updates may be missing, and nobody has got an answer of
 * the service since. It holds from the moment a daemon starts, until `closeGap` has set aside what there was.
 */
export const isAway = (r: Reader, account: string, now: number): boolean =>
  missedSince(r, account, now) !== null;
/**
 * Before the first new update is kept: when some were lost, deletions and what the owner has taken away from the bot may be
 * among them, so that nothing of before is read until its chat writes again (rule 21). True: there was a gap.
 */
export function closeGap(t: Tx, a: Account, now: number): boolean {
  const from = missedSince(t, a.id, now);
  if (from === null) return false;
  withholdAll(t, a.id);
  tellSetAside(t, a, wasOffline(Math.max(1, Math.round((now - from) / HOUR))), now);
  const all = [...(noteOf<Gap[]>(t, a.id, GAPS) ?? []), { from, to: now }].slice(-MOST_GAPS);
  note(t, a.id, GAPS, all, now);
  return true;
}

/** For the digests: when this space was not looked at. */
export const telegramGaps =
  (store: () => Store) =>
  (runId: string, from: number, to: number): DigestGap[] =>
    store().readTx((r) =>
      accountsOf(r, TELEGRAM, readRun(r, runId).space).flatMap((a) =>
        (noteOf<Gap[]>(r, a.id, GAPS) ?? [])
          .filter((g) => g.from < to && from < g.to)
          .map((g) => ({ source: a.label, from: Math.max(g.from, from), to: Math.min(g.to, to) })),
      ),
    );
