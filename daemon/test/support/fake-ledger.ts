import type { Host } from '../../src/host.ts';
import type { MemoryLedgerEntry, PurgeEntry } from '../../src/ports.ts';

/** What the parts beside memory ask of the ledger. */
export const NOBODY = {
  stopped: () => undefined,
  serviceDeleted: () => undefined,
  onStopped: () => undefined,
  onPurged: () => undefined,
};

/** The ledger beside the backups, in memory. It outlives a kill, and refuses while it is `broken`. */
export class FakeLedger {
  readonly lines: MemoryLedgerEntry[] = [];
  broken = false;
  /** Runs before a line is taken. */
  before: (e: MemoryLedgerEntry) => void = () => undefined;

  readonly extend = (h: Host): void =>
    h.provide('revocationLedger', {
      ...NOBODY,
      append: (e) => {
        if (this.broken) return Promise.reject(new Error('the disk of the backups is away'));
        this.before(e);
        const id = JSON.stringify(e);
        const at = this.lines.findIndex((l) => JSON.stringify(l) === id);
        return Promise.resolve(at >= 0 ? at + 1 : this.lines.push(e));
      },
      proof: (id) => ({ keyId: 'k'.repeat(22), sig: `proof of ${id}` }),
    });
  purges(): PurgeEntry[] {
    return this.lines.filter((e) => e.kind === 'purge');
  }
}
