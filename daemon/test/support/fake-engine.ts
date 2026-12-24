import type { DaemonModule, Host } from '../../src/host.ts';
import type { Clock, EngineControl } from '../../src/ports.ts';
import { fakeModule } from './fake-start.ts';

/** What a run that is stopped takes to end. The real engine allows it two seconds (SEC-127). */
const ENDS_AFTER_MS = 1500;

export interface FakeEngine extends EngineControl {
  module: DaemonModule;
  /** The runs at work now. */
  readonly busy: ReadonlySet<string>;
  readonly paused: boolean;
  pause(by: string): Promise<void>;
  resume(by: string): Promise<void>;
}

/**
 * An engine with busy runs, for lanes that only need its switch. Like the real one it keeps a pause in the database, so
 * that a restart leaves it paused, and a resume starts nothing that was stopped.
 */
export function fakeEngine(runs: readonly string[] = ['run_1', 'run_2', 'run_3']): FakeEngine {
  const busy = new Set<string>();
  let host: Host | null = null;
  let paused = false;
  const h = (): Host => {
    if (host === null) throw new Error('the fake engine is not wired yet');
    return host;
  };
  const turn = (to: boolean, by: string): void => {
    paused = to;
    h().store.tx((t) => {
      t.prepare("UPDATE meta SET value = ? WHERE key = 'paused'").run([to ? '1' : '0']);
      t.append({ type: to ? 'system.paused' : 'system.resumed', payload: { by } });
    });
  };
  const engine: EngineControl & Pick<FakeEngine, 'pause' | 'resume'> = {
    notify: () => undefined,
    steer: () => undefined,
    cancel: (runId) => void busy.delete(runId),
    stopsRun: () => null,
    async pause(by) {
      if (paused) return;
      turn(true, by);
      await after(h().clock, ENDS_AFTER_MS);
      busy.clear();
    },
    resume(by) {
      if (paused) turn(false, by);
      return Promise.resolve();
    },
  };
  const module = fakeModule('engine', {
    core: true,
    wire(wired) {
      host = wired;
      wired.provide('engine', engine);
    },
    reconcile() {
      busy.clear();
      const row = h().store.readTx((r) => r.prepare("SELECT value FROM meta WHERE key = 'paused'").get());
      paused = row?.['value'] !== '0';
      if (!paused) for (const run of runs) busy.add(run);
      return Promise.resolve();
    },
  });
  return {
    ...{ ...engine, module, busy },
    get paused() {
      return paused;
    },
  };
}

const after = (clock: Clock, ms: number): Promise<void> =>
  new Promise((resolve) => void clock.setTimer(ms, resolve));
