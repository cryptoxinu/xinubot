import type { Proof } from '@xinu/proto';
import type { LedgerSide } from '../backup/service.ts';
import type { Tx } from '../store/index.ts';
import type { Reader } from '../engine/rows.ts';
import type { PurgeEntry, RevocationLedger, ServiceDeleteEntry } from '../ports.ts';
import type { StopAgain } from './trust.ts';

/** What was forgotten, purged and revoked, in a file of its own that no older copy of the database can undo. */
export interface Revocations extends RevocationLedger {
  /**
   * In the transaction of the stop: the owner stopped this, or made it smaller, and no older copy brings it back. What
   * the owner signs again later stands.
   */
  stopped(t: Tx, thing: string, id: string): void;
  /**
   * In the transaction that removes the rows: messages that were seen deleted at their service. The line is on the disk
   * first, and after a kill between the two the start removes them.
   */
  serviceDeleted(t: Tx, e: Pick<ServiceDeleteEntry, 'id' | 'account' | 'digests'>): void;
  /** In `wire`, by the part whose thing it is. A line of a thing that nobody can stop again holds up the start. */
  onStopped(thing: string, again: StopAgain): void;
  /** In `wire`, by a part that purges what it keeps in a transaction of its own: things whose ids begin with `prefix`. */
  onPurged(prefix: string, by: PurgeOf): void;
}

/** What purges things of one kind without the purger of memory. */
export interface PurgeOf {
  /** The purges that this database knows, for a ledger that lacks their lines. */
  entries(r: Reader): PurgeEntry[];
  /** Does it again in a database that is older than the line. A repeat changes nothing. */
  again(t: Tx, e: PurgeEntry, line: { n: number; proof: Proof }): void;
}

/** What a start went through. */
export interface Replayed {
  applied: number;
  remaining: string[];
  unresolved: string[];
}

export const LEDGER_STATES = ['ok', 'behind', 'corrupt'] as const;
export type LedgerState = (typeof LEDGER_STATES)[number];

declare module '../host.ts' {
  interface PortMap {
    revocationLedger: Revocations;
    /** The ledger as a run of the backup needs it. */
    ledgerCopy: LedgerSide & { state(): LedgerState };
    /** What the last start had to do again, for the report of a restore. */
    ledgerReplay: { last(): Replayed };
  }
}
