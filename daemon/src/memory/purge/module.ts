import type { DaemonModule, Host } from '../../host.ts';
import { mountPurge } from '../../gateway/routes/memory.ts';
import { idMaker } from '../../ids.ts';
import { blankDenial, purgeRule } from '../../policy/index.ts';
import type { DataDir } from '../../store/datadir.ts';
import { forget } from '../../vault/items.ts';
import { letGoOfNames } from '../people-handed.ts';
import { keepOlderJoins } from '../people-store.ts';
import { DataPurger } from './purger.ts';

declare module '../../host.ts' {
  interface PortMap {
    purger: DataPurger;
  }
}

/**
 * Purging, apart from the rest of memory: it is core, so that a purge which a stop cut off ends before the daemon
 * listens. It stands before memory and behind the ledger of the backups (L34).
 */
export function purgeModule(o: { dir: DataDir }): DaemonModule {
  let purger: DataPurger;
  let unfollow = (): void => undefined;
  return {
    name: 'purge',
    core: true,
    requires: [
      'homeRepo',
      'actionPurge',
      'actionStates',
      'auditLog',
      'contactsSent',
      'grants',
      'mandates',
      'blobs',
      'ownerAuthority',
    ],
    wire(h: Host) {
      purger = new DataPurger({
        ...{ clock: h.clock, log: () => h.log, store: () => h.store, newId: idMaker(h.clock) },
        ...{ root: o.dir.root, blobs: () => h.port('blobs'), home: () => h.port('homeRepo') },
        ...{ engine: () => h.optional('engine'), states: () => h.port('actionStates') },
        actions: () => h.port('actionPurge'),
        others: {
          told: (t, body) => void h.port('auditLog').append(t, { kind: 'purge', body }),
          audit: (t, rows, id) => h.port('auditLog').purge(t, rows, id),
          contact: (t, account, handle) => h.port('contactsSent').purge(t, account, handle),
          grant: (t, id, tombstoneId) => {
            h.port('grants').revoke(t, id, 'purged');
            h.port('mandates').purgeRow(t, 'term', id, tombstoneId);
          },
          mandate: (t, what, id, tombstoneId) => h.port('mandates').purgeRow(t, what, id, tombstoneId),
          denial: blankDenial,
          rule: purgeRule,
          vaultItem: (t, item) =>
            void forget(t, item, {
              ...{ audit: h.port('auditLog'), clock: h.clock },
              line: (id, refs) => h.optional('ledgerPort')?.purged(t, id, refs) ?? { n: 0 },
            }),
        },
        revocations: () => h.optional('revocationLedger'),
        without: () => h.without(),
      });
      h.provide('purger', purger);
      mountPurge({ purger: () => purger, authority: () => h.port('ownerAuthority') });
    },
    reconcile(h) {
      unfollow = h.store.onCommit((events) => purger.saw(events));
      // A removal that was under way can take the notes from which this is read.
      h.store.tx((t) => {
        keepOlderJoins(t);
        letGoOfNames(t);
      });
      return purger.resume();
    },
    async stop() {
      unfollow();
      await purger.stop();
    },
  };
}
