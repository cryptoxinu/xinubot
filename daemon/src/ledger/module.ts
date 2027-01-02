import { join } from 'node:path';
import type { DaemonModule, Host } from '../host.ts';
import { registerResumeGuard, registerSpaceGate, spaceOpened } from '../engine/registry.ts';
import { XinuError } from '../errors.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DataDir } from '../store/datadir.ts';
import { Ledger } from './ledger.ts';
import { REMOVAL_OPEN } from './open-lines.ts';
import { endTrust } from './trust.ts';

/** Before the part that purges (L12) and before anything listens. */
export function ledgerModule(o: { dir: DataDir; isCopy?: boolean }): DaemonModule {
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
        isCopy: o.isCopy ?? false,
        backups: () => h.optional('backupService'),
        updates: () => h.optional('updates'),
        pause: () => h.port('engine').pause('ledger'),
        whole: (t) => h.optional('mandates')?.reconciled(t),
        opened: () => {
          h.port('engine').notify('');
          spaceOpened();
        },
        end: (t, e) =>
          endTrust(t, e, {
            ...{ devices: h.port('devices'), policy: h.port('policyChanges'), stops: made.stops },
          }),
      });
      ledger = made;
      h.provide('revocationLedger', made);
      h.provide('ledgerPort', made);
      h.provide('ledgerCopy', made);
      h.provide('ledgerReplay', made);
      registerSpaceGate('ledger', (space) => made.isClosed(space));
      onNoticeAction(REMOVAL_OPEN, (t, _, action) => {
        if (action !== 'go_on') throw new XinuError('unsupported', 'this notice has no such button');
        made.goOn(t);
        return 'final';
      });
      registerResumeGuard('ledger', (r) => {
        const count = made.awaited(r).length;
        if (count === 0)
          return made.owes()
            ? {
                reason: 'ledger_owed',
                text: 'something that you removed is still being removed here. Try again in a moment',
              }
            : null;
        const who = count === 1 ? 'one device' : `${count} devices`;
        return {
          reason: 'ledger_missing',
          text: `the backup came without the list of what was removed. Pair ${who} again, or revoke what will not return`,
        };
      });
    },
    async reconcile(h) {
      if (ledger === null) return;
      const restore = h.optional('restoreSteps');
      try {
        const all = ledger;
        await all.reconcile(async (done) => restore?.replayed(done, all.purges()));
      } catch (e) {
        restore?.failed(e);
        throw e;
      }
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
