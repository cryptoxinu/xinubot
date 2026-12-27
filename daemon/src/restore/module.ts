import type { Json } from '@xinu/proto';
import { Said } from '../backup/health.ts';
import type { RunResult } from '../backup/service.ts';
import { epochChanged } from '../engine/module.ts';
import { faultAt } from '../engine/fault.ts';
import { epochOf, isPaused } from '../gateway/meta.ts';
import type { DaemonModule, Host } from '../host.ts';
import type { Replayed } from '../ledger/port.ts';
import type { DataDir } from '../store/datadir.ts';
import { type Journal, RestoreFiles, isPast } from './journal.ts';
import { mountPutBack } from './put-back.ts';
import { type RestoreReport, noteReport, reportFromRows, reportIn, reportOf } from './report.ts';
import { heldSets } from './restored.ts';
import { type RestoreService, RestoreTests } from './test.ts';
import { commitRestore } from './transaction.ts';

/** What the parts that end a restore tell the one that began it. */
export interface RestoreSteps {
  /** The ledger, at the end of its `reconcile`. */
  replayed(done: Replayed, purges: readonly { n: number; id: string }[]): Promise<void>;
  /** The ledger could not be gone through. */
  failed(e: unknown): void;
  /** The backup, after a run that worked or failed: with one that worked the claim is written, and a restore ends. */
  ran(done: RunResult | null, why?: string): Promise<void>;
  /** A first set under the new epoch is still to be made. */
  owesSet(): boolean;
  /** The sets that a restore of the last 14 days began from. */
  heldSets(): string[];
  /** The data is not all back, or the owner has not let the system go on yet. The first set after it does not count. */
  waitsForOwner(): boolean;
}

declare module '../host.ts' {
  interface PortMap {
    restoreSteps: RestoreSteps;
    restoreService: RestoreService;
  }
}

/**
 * Right after the store: the transaction of a restore comes before any other part reads a row (R-101, step 6).
 * `isCopy`: of a daemon that waits for the owner's word, which has no part that makes a backup (R-542).
 */
export function restoreModule(o: { dir: DataDir; isCopy?: boolean }): DaemonModule {
  const files = new RestoreFiles(o.dir.root);
  let host: Host;
  let said: Said;
  let follows = false;
  let last = 'none';

  /**
   * Until the owner has accepted it in Xinu Host, that Mac signs nothing. So when the file is gone or damaged, the
   * database says the same. A file of an earlier restore is none.
   */
  const readReport = (): RestoreReport | null => {
    const file = files.report<RestoreReport>();
    return host.store.readTx((r) => {
      if (file?.epoch === epochOf(r)) return file;
      return reportIn(r) ?? (files.journal() === null ? reportFromRows(r) : null);
    });
  };
  function writeReport(report: RestoreReport): void {
    host.store.tx((t) => noteReport(t, report, host.clock.now()));
    files.writeReport(report);
  }

  const steps: RestoreSteps = {
    async replayed(done, purges) {
      const journal = files.journal();
      if (journal === null || isPast(journal, 'replayed')) return;
      FAULT: await faultAt('before_restore_replayed');
      const found = files.found();
      writeReport(host.store.readTx((r) => reportOf(r, { journal, found, replayed: done, purges })));
      FAULT: await faultAt('after_restore_replayed');
      files.moved('replayed');
      endRollback();
    },
    failed(e) {
      if (files.journal() !== null) files.failed(e);
    },
    async ran(done, why) {
      if (!steps.owesSet()) return;
      const report = readReport();
      // Without a report that can be read the restore ends all the same.
      if (report !== null) {
        const checks = report.checks.filter((c) => c.name !== 'first_set');
        const first = { name: 'first_set', ok: done !== null, ...(why === undefined ? {} : { detail: why }) };
        writeReport({ ...report, checks: [...checks, first] });
      }
      if (done === null) return;
      if (files.owesSet()) files.oweSet(false);
      if (files.journal() === null) return;
      FAULT: await faultAt('before_restore_claimed');
      files.moved('claimed');
      FAULT: await faultAt('after_restore_claimed');
      FAULT: await faultAt('before_restore_done');
      files.done();
      FAULT: await faultAt('after_restore_done');
      say();
    },
    owesSet: () => {
      const j = files.journal();
      if (j !== null) return isPast(j, 'replayed');
      if (files.owesSet()) return true;
      // Xinu Host has dropped a damaged journal (rule 22). The report still says whether there was a first set.
      const checks = readReport()?.checks;
      return checks !== undefined && !checks.some((c) => c.name === 'first_set' && c.ok);
    },
    heldSets: () => host.store.readTx((r) => heldSets(r, host.clock.now())),
    waitsForOwner,
  };

  /**
   * The data is back and the ledger has been gone through, so a rollback is over, and the next update or way back is free
   * (R-542). A restore on a new Mac goes on until its first set is made.
   */
  function endRollback(): void {
    const j = files.journal();
    if (j?.kind !== 'rollback' || !isPast(j, 'replayed')) return;
    files.oweSet(true);
    files.done();
  }

  /** Until the owner lets the system go on, there is a report to read. After the way back of an update there is none. */
  function state(): string {
    const j = files.journal();
    if (j?.error !== undefined) return 'failed';
    if (j !== null) return j.step;
    return waitsForOwner() ? 'awaiting_owner' : 'none';
  }
  function waitsForOwner(): boolean {
    const j = files.journal();
    if (j !== null && (j.error !== undefined || !isPast(j, 'replayed'))) return true;
    const report = readReport();
    if (report?.resumedAt !== undefined) return false;
    // Without a report that can be read the pause alone tells it, as long as the restore is not over.
    if (report === null ? j === null : report.kind !== 'restore') return false;
    return host.store.readTx((r) => isPaused(r) && (report === null || epochOf(r) === report.epoch));
  }
  function resumed(): void {
    const report = readReport();
    if (report !== null && report.resumedAt === undefined)
      writeReport({ ...report, resumedAt: host.clock.now() });
  }
  /** That there is nothing to say is no news. */
  function say(): void {
    const now = state();
    if (now !== last) said.say('restore', now);
    last = now;
  }

  return {
    name: 'restore',
    core: true,
    requires: ['audit', 'grants', 'engine', 'identity'],
    wire(h) {
      host = h;
      said = new Said(() => h.store);
      h.provide('restoreSteps', steps);
      const tests = new RestoreTests({
        ...{ clock: h.clock, store: () => h.store, audit: () => h.port('audit') },
        backups: () => h.port('backupService'),
      });
      h.provide('restoreService', tests);
      mountPutBack(h);
      h.provide('lightTest', tests.light);
      h.extend('healthParts', (health) => health.also(() => [{ component: 'restore', state: state() }]));
      h.extend('hostAnswers', (x) =>
        x.handle('daemon.restore_status', () => statusOf(files, state(), readReport()) as unknown as Json),
      );
    },
    async reconcile() {
      endRollback();
      const j = files.journal();
      if (j === null || isPast(j, 'committed')) return;
      try {
        FAULT: await faultAt('before_restore_committed');
        commitRestore(
          {
            ...{ store: host.store, clock: host.clock, audit: host.port('audit'), epochChanged },
            ...{ grants: host.port('grants'), identityPub: host.port('identity').publicKey() },
          },
          j,
          files.found(),
        );
        FAULT: await faultAt('after_restore_committed');
        files.moved('committed');
      } catch (e) {
        files.failed(e);
        throw e;
      }
    },
    work() {
      const j = files.journal();
      if (j !== null && isPast(j, 'claimed')) files.done();
      say();
      // Its turn could be a minute away, and until then there is no set of what was restored.
      if (o.isCopy !== true && steps.owesSet()) void host.need('backup');
      if (follows) return Promise.resolve();
      follows = true;
      host.store.onCommit((events) => {
        if (!events.some((e) => e.type === 'system.resumed')) return;
        resumed();
        say();
      });
      return Promise.resolve();
    },
  };
}

/** For Xinu Host and the command line: where a restore stands, and its report. */
export function statusOf(
  files: RestoreFiles,
  state: string,
  report: RestoreReport | null,
): {
  state: string;
  journal: Pick<Journal, 'kind' | 'set' | 'step' | 'error'> | null;
  report: RestoreReport | null;
} {
  const j = files.journal();
  const journal =
    j === null
      ? null
      : { kind: j.kind, set: j.set, step: j.step, ...(j.error === undefined ? {} : { error: j.error }) };
  return { state, journal, report };
}
