import type { TestContext } from 'node:test';
import { type Logger, createLogger } from '../../src/log.ts';
import {
  type DaemonModule,
  type Host,
  type ModuleEntry,
  type Running,
  type StartOptions,
  type Steps,
  start,
} from '../../src/host.ts';
import type { Clock } from '../../src/ports.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { type DataDir, dataDir, openDataDir } from '../../src/store/datadir.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { type OpenedStore, openStore } from '../../src/store/index.ts';
import { takeWriterLock } from '../../src/store/lock.ts';
import { storeModule } from '../../src/store/module.ts';
import { FakeClock } from './fake-clock.ts';
import { hearsLeftOut } from './left-out.ts';
import { onEnd } from './on-end.ts';
import { tempRoot } from './temp-store.ts';
import { withoutHost } from '../../src/policy/host-view.ts';

/** A module that does nothing but what a test gives it. */
export const fakeModule = (name: string, o: Partial<DaemonModule> = {}): DaemonModule => ({
  ...{ name, core: false, requires: [], wire: () => undefined },
  ...o,
});

export interface FakeStart {
  dir: DataDir;
  clock: FakeClock;
  log: Logger;
  lines: string[];
  /** The one that every text passes on its way to the disk. */
  redactor: PatternRedactor;
  /** What happened, in order: the steps, and whatever a test adds. */
  told: string[];
  /** Whether something listens. */
  serving: boolean;
  host: Host | null;
  store: OpenedStore | null;
  /** The last daemon is gone as after a kill: its database is closed, its lock is free and nobody stops it. */
  abandon(): void;
  /** Stops it as the system does. The end of a test does it too. */
  stop(): Promise<void>;
  start(
    modules: readonly (DaemonModule | ModuleEntry)[],
    o?: {
      steps?: Partial<Steps>;
      buildKind?: StartOptions['buildKind'];
      clock?: Clock;
      /** Parts may be left out of this start. Without it a test hears at once which one was, and why. */
      mayBeShort?: true;
    },
  ): Promise<Running>;
}

/**
 * Starts a daemon with the real folder, lock, store and first module, and with the other modules of a test. `open`: the
 * labs, which are about what happens later, begin with a database that is ready.
 */
export function fakeStart(
  t: TestContext,
  {
    dir = dataDir(tempRoot(t)),
    open = openStore,
  }: { dir?: DataDir | undefined; open?: typeof openStore } = {},
): FakeStart {
  const clock = new FakeClock();
  const redactor = new PatternRedactor();
  const lines: string[] = [];
  const { log, requireWhole } = hearsLeftOut(createLogger({ write: (l) => lines.push(l), clock, redactor }));
  const running: Running[] = [];
  let unlock = (): void => undefined;
  const f: FakeStart = {
    ...{ dir, clock, log, lines, redactor, told: [], serving: false, host: null, store: null },
    abandon() {
      f.store?.close();
      unlock();
      running.pop();
    },
    async stop() {
      for (const daemon of running.splice(0)) {
        const stopped = daemon.stop();
        await clock.advance(10_000);
        await stopped;
      }
    },
    async start(modules, o = {}) {
      const steps: Steps = {
        guard: () => {
          f.told.push('guard');
          openDataDir(dir.root);
        },
        helper: () => void f.told.push('helper'),
        restore: () => {
          f.told.push('restore');
          const lock = takeWriterLock(dir);
          unlock = () => lock.release();
          return unlock;
        },
        store: () => {
          f.told.push('store');
          const openDriver: typeof openDatabase = (...a) => {
            f.told.push('open');
            return openDatabase(...a);
          };
          f.store = withoutHost(open({ dir, clock, redactor, log, openDriver }));
          return f.store;
        },
        serve: (host) => {
          f.told.push('serve');
          f.host = host;
          f.serving = true;
          return () => {
            f.told.push('stop serving');
            f.serving = false;
          };
        },
        ...o.steps,
      };
      const entries = [{ module: storeModule({ dir, redactor }) }, ...modules].map((m) =>
        'module' in m ? m : { module: m },
      );
      const daemon = await start({
        ...{ clock: o.clock ?? clock, log, entries, steps },
        ...(o.buildKind === undefined ? {} : { buildKind: o.buildKind }),
      });
      running.push(daemon);
      if (o.mayBeShort !== true) requireWhole();
      return daemon;
    },
  };
  onEnd(t, () => f.stop());
  return f;
}
