import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { JsonObject } from '@xinu/proto';
import { reasonOf, trouble } from '../backup/destination.ts';
import type { Backups, LightTest } from '../backup/jobs.ts';
import { noteDrill, noteTested } from '../backup/known.ts';
import type { Trial } from '../backup/service.ts';
import { XinuError } from '../errors.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { dataDir, openDataDir } from '../store/datadir.ts';
import { RestoreFiles } from './journal.ts';
import { place } from './place.ts';
import type { RestoreReport } from './report.ts';

/** The bundler puts it beside the daemon. */
const BUNDLED = join(import.meta.dirname, 'rehearsal.mjs');
const PROGRAM = existsSync(BUNDLED) ? BUNDLED : join(import.meta.dirname, 'rehearsal-worker.ts');

const DID = { light: 'test', drill: 'drill' } as const;
/** The set itself is not as it was written. */
const BROKEN = ['set_damaged', 'set_forged', 'file_missing'];

export interface RestoreService {
  /** Restores a set, without a name the newest good one, into a copy that is gone afterwards. The data here is not touched. */
  test(mode: 'light' | 'drill', set?: string): Promise<RestoreReport>;
}

interface TestParts {
  clock: Clock;
  store: () => Store;
  audit: () => AuditSink;
  backups: () => Backups;
  free?: () => Promise<number>;
}

export class RestoreTests implements RestoreService {
  readonly #p: TestParts;

  constructor(p: TestParts) {
    this.#p = p;
  }

  async test(mode: 'light' | 'drill', wanted?: string): Promise<RestoreReport> {
    const { clock, store, backups, free } = this.#p;
    const set = wanted ?? backups().newestToTest();
    if (set === null) throw new XinuError('not_found', 'there is no backup yet', { reason: 'no_backup' });
    const report = await backups()
      .lend(async (trial) => {
        const root = join(trial.folder, 'trial');
        const files = new RestoreFiles(openDataDir(root).root);
        files.emptyStaging();
        files.write({ v: 1, kind: 'restore', set, minEpoch: 1, startedAt: clock.now(), step: 'begun' });
        try {
          await place(files, {
            ...{ worker: trial.worker, open: () => Promise.resolve(trial.place), isTest: true },
            ...(mode === 'light' ? { sample: (blobs) => trial.choose(blobs) } : {}),
            ...(free === undefined ? {} : { free }),
          });
          const report = await inThread(root, trial);
          const { opened, lost } = files.found();
          const named = (unread: boolean): string[] =>
            lost.flatMap((l) => ((l.unread === true) === unread ? (l.stored ?? []) : []));
          const [bad, unread] = [named(false), named(true)];
          await trial.noted({ set, opened, bad, unread, broken: false }, dataDir(root).database);
          // Not a word against the set: the next test tries it again.
          if (unread.length > 0 && bad.length === 0) throw trouble('destination_unreadable');
          return report;
        } catch (e) {
          if (BROKEN.includes(reasonOf(e) ?? ''))
            await trial.noted({ set, opened: [], bad: [], unread: [], broken: true });
          throw e;
        }
      })
      .catch((e: unknown) => {
        this.#audit({ did: DID[mode], set, ok: false });
        throw e;
      });
    const ok = held(report);
    store().tx((t) => {
      const now = clock.now();
      if (ok) noteTested(t, set, now);
      if (ok && mode === 'drill') noteDrill(t, now);
    });
    this.#audit({ did: DID[mode], set, ok });
    return report;
  }
  #audit(body: JsonObject): void {
    this.#p.store().tx((t) => this.#p.audit().append(t, { kind: 'backup', body }));
  }

  readonly light: LightTest = async (set, mode = 'light') => {
    const report = await this.test(mode, set);
    return { set: report.set, ok: held(report) };
  };
}

export const held = (report: RestoreReport): boolean => report.checks.every((c) => c.ok);

type Said =
  { report: RestoreReport } | { error: { code: XinuError['code']; message: string; details?: JsonObject } };

async function inThread(root: string, trial: Trial): Promise<RestoreReport> {
  if (trial.signal.aborted) throw trouble('stopped');
  // Nothing of what this process was given goes along, and no output but the one answer.
  const worker = new Worker(PROGRAM, {
    ...{ workerData: { root }, env: {}, argv: [], execArgv: [], stdout: true, stderr: true },
  });
  trial.endsWith(() => worker.terminate());
  try {
    const said = await new Promise<Said>((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', () => reject(new XinuError('tool_failed', 'the thread of the test failed')));
      worker.once('exit', () => reject(new XinuError('tool_failed', 'the thread of the test ended')));
    });
    if ('report' in said) return said.report;
    const { code, message, details } = said.error;
    throw new XinuError(code, message, details);
  } finally {
    await worker.terminate();
  }
}
