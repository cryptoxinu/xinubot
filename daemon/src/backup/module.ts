import type { BackupStatus, BackupTestRequest, Json, Operation } from '@xinu/proto';
import { mayBegin } from '../engine/background.ts';
import { XinuError } from '../errors.ts';
import { registerSystemJob } from '../engine/registry.ts';
import type { DaemonModule, Host } from '../host.ts';
import { type RouteInput, mount, started } from '../routes.ts';
import type { DataDir } from '../store/datadir.ts';
import type { HostAnswers } from '../helper/ports.ts';
import { openOf } from '../store/index.ts';
import { HelperDestination } from './helper-destination.ts';
import { trouble } from './destination.ts';
import { Backups, type LightTest } from './jobs.ts';
import { drillDueAt, noteExportPub, placeOf } from './known.ts';
import { LossList, ownLosses } from './loss-list.ts';
import { type KeyBundle, parseBundle } from './recovery-key.ts';
import { BackupRunner } from './service.ts';
import { readSetName } from './set.ts';

declare module '../host.ts' {
  interface PortMap {
    backupService: Backups;
    lossList: LossList;
    /** For who works with a plain copy too: never beside a backup, and ended with it. */
    copyTurns: Pick<BackupRunner, 'aside'>;
    /** What tries a set, from the part that restores one. */
    lightTest: LightTest;
  }
}

/** The key of the backups, read for one run and dropped after it (rule 12). */
export async function backupKey(h: Host): Promise<KeyBundle> {
  try {
    return await parseBundle(
      (await h.port('helper').call('system.secret_get', { name: 'backup.key' })).value,
    );
  } catch (e) {
    if (e instanceof XinuError && e.code === 'not_found') throw trouble('not_configured');
    throw e;
  }
}

/** The nightly backup, what thins it out, and what the owner sees of it. It works while everything else is paused. */
export function backupModule(o: { dir: DataDir; version: () => string }): DaemonModule {
  let parts: { backups: Backups; lossList: LossList } | null = null;
  return {
    name: 'backup',
    core: false,
    requires: ['helper', 'blobs', 'identity', 'audit', 'homeRepo', 'dates', 'engine'],
    wire(h) {
      const destination = new HelperDestination({
        helper: { call: (m, p) => h.port('helper').call(m, p) },
        dataDir: o.dir.root,
      });
      const store = (): Host['store'] => h.store;
      const isBringing = (): boolean => h.optional('installation')?.bringsBack() === true;
      const configured = (): boolean => h.store.readTx((r) => placeOf(r)) !== null;
      const runner = new BackupRunner({
        ...{ clock: h.clock, log: h.log, dir: o.dir, version: o.version, store, key: () => backupKey(h) },
        blobs: () => h.port('blobs'),
        async home() {
          await started((module) => h.need(module), 'bots');
          return h.port('homeRepo');
        },
        ...{ identity: () => h.port('identity'), audit: () => h.port('audit') },
        ledger: () => h.optional('ledgerCopy'),
        destination: () => (configured() ? destination : null),
        isBringing,
        held: () => h.optional('restoreSteps')?.heldSets() ?? [],
        async superseded() {
          await h.port('engine').pause('backup');
          backups.replaced();
        },
        twin: (at) => backups.twinSeen(at),
      });
      const backups = new Backups({
        ...{ clock: h.clock, log: h.log, store, audit: () => h.port('audit'), runner },
        destination: () => (configured() ? destination : null),
        test: () => h.optional('lightTest'),
        ledger: () => h.optional('ledgerCopy')?.state() ?? 'ok',
        isBringing,
        mayTest: () => mayBegin(h, 'restore-test'),
        heavy: () => h.optional('installation')?.heavy() ?? Promise.resolve(() => undefined),
        ran: async (done, why) => h.optional('restoreSteps')?.ran(done, why),
      });
      const lossList = new LossList();
      lossList.source(() => ownLosses(h.store));
      parts = { backups, lossList };
      h.provide('backupService', backups);
      h.provide('lossList', lossList);
      h.provide('copyTurns', runner);
      h.extend('dates', (d) =>
        d.register('backup', () => {
          const at = h.store.readTx((r) => drillDueAt(r));
          const action = 'Open Xinu Host and try your recovery key.';
          return at === null ? [] : [{ kind: 'restore_drill', name: 'Recovery drill', at, action }];
        }),
      );
      h.extend('healthParts', (health) =>
        health.also(() => [
          { component: 'backup', state: backups.state() },
          { component: 'ledger', state: h.optional('ledgerCopy')?.state() ?? 'ok' },
          { component: 'restore_test', state: backups.testState() },
        ]),
      );
      h.extend('hostAnswers', (host) => answerHost(host, backups, lossList, h));
      mountBackup(backups);
      // Each job only begins its work: the jobs of the daemon run one after the other, and none waits for a disk.
      registerSystemJob('backup-nightly', 'daily@03:30', () => Promise.try(() => backups.nightly()));
      registerSystemJob('backup-housekeeping', 'every@60m', () =>
        Promise.try(() => backups.beginHousekeeping()),
      );
      registerSystemJob('restore-test', 'weekly@sun@04:30', () => Promise.try(() => backups.weekly()));
    },
    work(h) {
      parts?.lossList.close();
      // After a restore the first set comes at once, so that a second loss does not fall back to the old one (rule 26).
      if (h.optional('restoreSteps')?.owesSet() === true) parts?.backups.begin('owner');
      else if (mayBegin(h, 'backup-housekeeping')) parts?.backups.beginHousekeeping();
      return Promise.resolve();
    },
    async stop() {
      await parts?.backups.close();
    },
  };
}

/** What Xinu Host asks after the owner has confirmed it there (rules 21, 37 and 40). */
function answerHost(client: HostAnswers, b: Backups, losses: LossList, h: Host): void {
  client.handle('daemon.backup_configure', (p) => {
    b.configure(p);
    return { ok: true };
  });
  // A successful drill can add the export recipient without starting a backup.
  client.handle('daemon.backup_look', async () => {
    if (h.store.readTx(placeOf) !== null) {
      const key = await backupKey(h);
      h.store.tx((t) => {
        if (placeOf(t)?.fingerprint !== key.fingerprint)
          throw new XinuError('conflict', 'the recovery key has changed');
        noteExportPub(t, key.exportPub ?? null, h.clock.now());
      });
    }
    b.beginHousekeeping();
    return { ok: true };
  });
  client.handle('daemon.backup_status', () => b.status());
  client.handle('daemon.backup_keep', async ({ set, keep }) => {
    await b.keep(requireSet(set), keep);
    return { ok: true };
  });
  // Xinu Host has compared the key from the owner's paper with the one in the Keychain (rule 29).
  client.handle('daemon.restore_drill', ({ set }) => {
    startable(b);
    if (b.newestToTest() === null)
      throw new XinuError('not_found', 'there is no backup yet', { reason: 'no_backup' });
    b.beginTest(set === undefined ? undefined : requireSet(set), 'drill');
    return { ok: true };
  });
  client.handle('daemon.backup_put_back', () => {
    startable(b);
    b.beginPutBack();
    return { ok: true };
  });
  client.handle('daemon.backup_let_go', async ({ files }) => {
    await b.letGo(files);
    return { ok: true };
  });
  client.handle('daemon.loss_list', () => ({ items: losses.list() }));
}

function requireSet(set: string): string {
  if (readSetName(set) === null) throw new XinuError('not_found', 'there is no such set');
  return set;
}

function mountBackup(b: Backups): void {
  mount<RouteInput, BackupStatus>('GET /backup', { handle: () => ({ status: 200, response: b.status() }) });

  mount<RouteInput<Operation>, Json>('POST /backup/run', {
    handle(t) {
      startable(b);
      openOf(t).afterCommit.push(() => b.begin('owner'));
      return { status: 200, response: { started: true } };
    },
  });

  mount<RouteInput<BackupTestRequest>, Json>('POST /backup/test', {
    async prepare({ body: { mode, set } }) {
      startable(b);
      if (set !== undefined) requireSet(set);
      return mode === 'light' ? null : await b.verify(set);
    },
    handle(t, { body: { mode, set } }, _c, checks) {
      if (mode === 'verify') return { status: 200, response: { checks: checks as Json } };
      openOf(t).afterCommit.push(() => b.beginTest(set));
      return { status: 200, response: { started: true } };
    },
  });
}

function startable(b: Backups): void {
  if (b.state() === 'not_configured') throw trouble('not_configured');
  if (b.running) throw trouble('busy');
  if (b.isBringing) throw trouble('restore_open');
}
