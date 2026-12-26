import type { Check } from '../backup/service.ts';
import type { Reader } from '../engine/rows.ts';
import { epochOf } from '../gateway/meta.ts';
import { metaOf, putMeta } from '../backup/claim.ts';
import { XinuError } from '../errors.ts';
import type { Replayed } from '../ledger/port.ts';
import { itemsInForce } from '../policy/signed-items.ts';
import type { Tx } from '../store/index.ts';
import type { Found, Journal } from './journal.ts';
import { didIn, isAwaited, lastRestore, readWith } from './restored.ts';

/** What Xinu Host shows after a restore, and what a test of a set comes to. Ids and numbers alone (SEC-100). */
export interface RestoreReport {
  kind: 'restore' | 'rollback';
  set: string;
  /** When the data is of: older than the set when nobody had read of the restore before this one. */
  setAt: number;
  epoch: number;
  installId: string;
  checks: Check[];
  ledgerCopy: 'ok' | 'missing';
  replayed: number;
  /** Files that nobody could clean of what a line purges. */
  remaining: string[];
  /** Sends whose text was purged and that may have gone out. */
  unresolved: string[];
  /** Files that the backup should have and that do not open. The owner let the restore go on without them. */
  lost: string[];
  /** Files that were lost before the backup was made, also those that the owner had let go. */
  lostBefore: string[];
  devicesRevoked: number;
  /** Purges that are newer than the set. They were done again. */
  olderThanPurges: number;
  expired: number;
  unconfirmed: string[];
  draftsExpired: number;
  grantsSuspended: string[];
  automationsHeld: number;
  accountsToSignIn: string[];
  /** What the owner had signed and must sign again before it counts: limits, model providers and wider settings. */
  settingsToSign: string[];
  /** The version that made the set, when it is newer than the one that restored it. */
  newer?: string;
  /** When the owner let the system go on. */
  resumedAt?: number;
}

export function reportOf(
  r: Reader,
  o: {
    journal: Pick<Journal, 'kind' | 'set' | 'newer'>;
    found: Pick<Found, 'setAt' | 'checks' | 'ledgerCopy' | 'ledgerN' | 'purges' | 'lost' | 'lostBefore'>;
    replayed: Replayed;
    purges: readonly { n: number; id: string }[];
  },
): RestoreReport {
  const did = didIn(r);
  if (did === null) throw new XinuError('conflict', 'nothing was restored');
  const { journal, found, replayed, purges } = o;
  const last = lastRestore(r);
  const [first] = last === undefined ? [] : readWith(r, last);
  return {
    ...{ kind: journal.kind, set: journal.set, setAt: first?.setAt ?? found.setAt, epoch: epochOf(r) },
    installId: metaOf(r, 'install_id') ?? '',
    ...{ checks: found.checks, ledgerCopy: found.ledgerCopy, replayed: replayed.applied },
    ...{ remaining: replayed.remaining, unresolved: replayed.unresolved },
    olderThanPurges: purges.filter((p) =>
      found.purges === null ? p.n > found.ledgerN : !found.purges.includes(p.id),
    ).length,
    ...{ lost: found.lost.map((l) => l.plain), lostBefore: found.lostBefore },
    ...did,
    ...(journal.newer === undefined ? {} : { newer: journal.newer }),
    settingsToSign: itemsInForce(r)
      .filter((i) => i.trust === 'lapsed')
      .map((i) => i.id),
  };
}

/**
 * What the database alone says of the last restore, when its journal was damaged and dropped before the report was
 * written: Xinu Host always has one to show, so that nobody waits for a page that never comes (R-564).
 */
export function reportFromRows(r: Reader): RestoreReport | null {
  const last = lastRestore(r);
  if (last === undefined || last.epoch !== epochOf(r)) return null;
  const { setAt, lost, lostBefore } = last;
  const ledgerCopy = isAwaited(r) ? 'missing' : 'ok';
  return reportOf(r, {
    journal: last,
    found: {
      ...{ setAt, ledgerCopy, ledgerN: 0, purges: null },
      ...{ checks: [], lost: lost.map((plain) => ({ plain, stored: null })), lostBefore },
    },
    replayed: { applied: 0, remaining: [], unresolved: [] },
    purges: [],
  });
}

/** What `restore/report.json` says, once more. */
const REPORT = 'restore_report';
export const noteReport = (t: Tx, report: RestoreReport, now: number): void =>
  putMeta(t, REPORT, JSON.stringify(report), now);
/** Null also for one of another epoch, as a set may hold the report of a restore before it. */
export function reportIn(r: Reader): RestoreReport | null {
  const text = metaOf(r, REPORT);
  const report = text === null ? null : (JSON.parse(text) as RestoreReport);
  return report?.epoch === epochOf(r) ? report : null;
}
