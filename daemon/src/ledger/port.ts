import type { Proof } from '@xinu/proto';
import type { LedgerSide } from '../backup/service.ts';
import type { Tx } from '../store/index.ts';
import type { Reader } from '../engine/rows.ts';
import type { MemoryLedgerEntry, PurgeEntry } from './entries.ts';
import type { StopAgain } from './trust.ts';

/** What was forgotten, purged and revoked, in a file of its own that no older copy of the database can undo. */
export interface RevocationLedger {
  /**
   * Resolves with the number of the line once it is on the disk, and, for a purge, once no backup that is under way
   * still holds a plain copy. A repeat adds no line.
   */
  append(e: MemoryLedgerEntry): Promise<number>;
  /**
   * In the transaction of the stop: the owner stopped this, or made it smaller, and no older copy brings it back. What
   * the owner signs again later stands.
   */
  stopped(t: Tx, thing: string, id: string): void;
  /** In `wire`, by the part whose thing it is. A line of a thing that nobody can stop again holds up the start. */
  onStopped(thing: string, again: StopAgain): void;
  /** In `wire`, by a part that purges what it keeps in a transaction of its own: things whose ids begin with `prefix`. */
  onPurged(prefix: string, by: PurgeOf): void;
  /** By the id of the tombstone, the device or the key. */
  proof(id: string): Proof;
}

/** What purges things of one kind without the purger of memory. */
export interface PurgeOf {
  /** The purges that this database knows, for a ledger that lacks their lines. */
  entries(r: Reader): PurgeEntry[];
  /** Does it again in a database that is older than the line. A repeat changes nothing. */
  again(t: Tx, e: PurgeEntry, line: { n: number; proof: Proof }): void;
}

/** L12: what removes, and does it again in a database that is older than the line. */
export interface Purger {
  entries(): MemoryLedgerEntry[];
  reapply(e: MemoryLedgerEntry): Promise<{ tombstoneId: string; remaining: string[]; unresolved: string[] }>;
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
    revocationLedger: RevocationLedger;
    purger: Purger;
    /** The ledger as a run of the backup needs it. */
    ledgerCopy: LedgerSide & { state(): LedgerState };
    /** What the last start had to do again, for the report of a restore. */
    ledgerReplay: { last(): Replayed };
  }
}
