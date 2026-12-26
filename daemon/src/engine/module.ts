import { statfs } from 'node:fs/promises';
import { availableParallelism, loadavg } from 'node:os';
import type { SendTarget } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { takeBackRuns } from './disowned.ts';
import type { DaemonModule } from '../host.ts';
import type { AuditSink, EngineControl } from '../ports.ts';
import type { DispatchGate } from '../policy/types.ts';
import { dataDir } from '../store/datadir.ts';
import type { Tx } from '../store/index.ts';
import { registerArchive } from './archive.ts';
import { cancelMandate } from './cancel.ts';
import { Engine } from './engine.ts';
import { defineFaultPoints } from './fault.ts';
import { intentIn } from './intent.ts';
import { epochChange } from './recovery.ts';
import { destinationOf, keysFor } from './send-keys.ts';
import type {
  ActionPurge,
  ActionStates,
  BigPieces,
  Budget,
  DesktopCommit,
  DesktopDestination,
  Effects,
  EngineSignals,
  HostProbe,
  LinkedRunsPort,
  PauseSwitch,
  Quotas,
  ResourceLeases,
  RunPlanner,
  RunWorker,
  SiteTarget,
} from './types.ts';

export { actionContent } from './freeze.ts';
export { expectedBackAt } from './rows.ts';
export { LONG_WORK } from './go-on.ts';
export { answerNow } from './word-waits.ts';
export { onActionState, onArchive, registerDesktopTarget, registerEffect } from './registry.ts';
export {
  type LinkHooks,
  automationWork,
  onMandateLimit,
  registerResumeGuard,
  registerSpaceGate,
  registerSystemJob,
  setAutomationGate,
  setLinkHooks,
} from './registry.ts';
export * from './types.ts';

declare module '../host.ts' {
  interface PortMap {
    engine: EngineControl;
    pauseSwitch: PauseSwitch;
    effects: Effects;
    actionStates: ActionStates;
    signals: EngineSignals;
    budget: Budget;
    leases: ResourceLeases;
    linkedRuns: LinkedRunsPort;
    quotas: Quotas;
    actionPurge: ActionPurge;
    bigPieces: BigPieces;
    /** L06. */
    gate: DispatchGate;
    audit: AuditSink;
    /** L05. */
    worker: RunWorker;
    planner: RunPlanner;
    /** L08. */
    hostProbe: HostProbe;
    /** What the engine goes by: that of the helper, or its own without one. */
    hostSample: HostProbe;
  }
}

FAULT: defineFaultPoints(
  'engine',
  [
    ...['lease', 'wait', 'reserve', 'settle', 'propose', 'approve', 'action_lease', 'dispatch', 'reask'],
    ...['receipt', 'terminal', 'checkpoint', 'leg'],
  ]
    .map((p) => `${p}_commit`)
    .concat('step_begin', 'step_end', 'effect_call')
    .flatMap((p) => [`before_${p}`, `after_${p}`]),
);

/** The engine of this process, for the functions of the contract that name none. */
let current: Engine | null = null;
const engine = (): Engine => {
  if (current === null) throw new XinuError('conflict', 'the engine is not wired yet');
  return current;
};

/** `occ:<occurrence>` or `msg:<message>` of the root: what every send of this run is for. */
export const intentOf = (runId: string): string => engine().store.readTx((r) => intentIn(r, runId));
export const sendKeys = (
  target: SendTarget | DesktopDestination | SiteTarget,
  text: string,
): { targetKey: string; textDigest: string } => keysFor(engine().store, target, text);
export const desktopDestination = (c: DesktopCommit): Promise<SendTarget | DesktopDestination> =>
  destinationOf(engine().store, c);
/** Inside the transaction of a restore, which has raised the epoch. */
export const epochChanged = (t: Tx): { expired: number; unconfirmed: string[] } => epochChange(engine(), t);

const systemProbe = (folder: string): HostProbe => ({
  async sample() {
    const disk = await statfs(folder);
    return {
      loadPerCore: (loadavg()[0] ?? 0) / availableParallelism(),
      freeDiskBytes: disk.bavail * disk.bsize,
    };
  },
});

export function engineModule(o: { folder: string }): DaemonModule {
  let own: Engine | null = null;
  const wired = (): Engine => own ?? engine();
  return {
    name: 'engine',
    core: true,
    requires: ['gate', 'audit', 'worker', 'blobs'],
    wire(h) {
      const e = new Engine(h, systemProbe(o.folder), dataDir(o.folder).startPaused);
      own = e;
      current = e;
      h.provide('engine', e);
      h.provide('pauseSwitch', e.pauseSwitch);
      h.provide('effects', e.effects);
      h.provide('actionStates', e.states);
      h.provide('signals', e.signals);
      h.provide('budget', e.budget);
      h.provide('hostSample', { sample: () => e.probe.sample() });
      h.provide('leases', e.leases);
      h.provide('linkedRuns', e.linked);
      h.provide('quotas', e.quotas);
      h.provide('bigPieces', e.pieces);
      h.provide('actionPurge', e.purge);
      h.extend('healthParts', (parts) => parts.also(() => e.host.health(), ['disk']));
      h.extend('mandates', (m) => m.onStop((t, id) => void cancelMandate(e, t, id)));
      registerArchive(() => e);
      h.extend('devices', (d) => d.onDisowned((t, gone) => takeBackRuns(e, t, gone)));
    },
    reconcile() {
      wired().reconcile();
      return Promise.resolve();
    },
    work: (_, { signal }) => wired().work(signal),
    stop: () => wired().stop(),
  };
}
