import { join } from 'node:path';
import type { DaemonModule, Host } from '../host.ts';
import type { DataDir } from '../store/datadir.ts';
import { Ledger } from './ledger.ts';
import { endTrust } from './trust.ts';

/** Before the part that purges (L12) and before anything listens. */
export function ledgerModule(o: { dir: DataDir }): DaemonModule {
  let ledger: Ledger | null = null;
  return {
    name: 'ledger',
    core: true,
    requires: ['engine', 'identity', 'devices', 'policyChanges', 'audit'],
    wire(h: Host) {
      const made = new Ledger({
        ...{ clock: h.clock, log: h.log, path: join(o.dir.root, 'ledger', 'revocations.jsonl') },
        store: () => h.store,
        identity: () => h.port('identity'),
        audit: () => h.port('audit'),
        purger: () => h.optional('purger'),
        backups: () => h.optional('backupService'),
        pause: () => h.port('engine').pause('ledger'),
        end: (t, e) => endTrust(t, e, { devices: h.port('devices'), policy: h.port('policyChanges') }),
      });
      ledger = made;
      h.provide('revocationLedger', made);
      h.provide('ledgerPort', made);
      h.provide('ledgerCopy', made);
      h.provide('ledgerReplay', made);
    },
    async reconcile() {
      await ledger?.reconcile();
    },
    work() {
      ledger?.begin();
      return Promise.resolve();
    },
    async stop() {
      await ledger?.close();
    },
  };
}
