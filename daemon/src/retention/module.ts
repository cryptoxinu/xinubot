import { registerSystemJob } from '../engine/module.ts';
import type { DaemonModule } from '../host.ts';
import { SWEEP_AGE_MS } from '../store/blobs.ts';
import type { DataDir } from '../store/datadir.ts';
import { emptyTemp } from '../store/temp.ts';
import { expireLogs } from './logs.ts';
import { DAY_MS, type NightParts, nightOf } from './night.ts';
import { expireAudit, expirePolicyLog, expireSessions } from './rows.ts';
import { expireRuns } from './runs.ts';

/**
 * Operational data expires (R-274): logs after 7 days, the detail of runs after 30, of which the totals of each month
 * stay. After the backup of the night and the archive, in small slices, each with a transaction of its own.
 */
export function retentionModule(o: { dir: DataDir }): DaemonModule {
  let stopped = false;
  let working: Promise<void> = Promise.resolve();
  return {
    name: 'retention',
    core: false,
    requires: ['blobs', 'actionPurge'],
    wire(h) {
      const p: NightParts = {
        ...{ clock: h.clock, log: () => h.log, store: () => h.store, blobs: () => h.port('blobs') },
        ...{ actionPurge: () => h.port('actionPurge'), stopping: () => stopped },
      };
      registerSystemJob('retention', 'daily@04:40', () => (working = expire(p, o.dir)));
    },
    async stop() {
      stopped = true;
      await working.catch(() => undefined);
    },
  };
}

/** Each part by itself, so that one that fails holds up no other. */
export async function expire(p: NightParts, dir: DataDir): Promise<void> {
  const n = nightOf(p);
  const began = p.clock.elapsed();
  const parts: [string, () => Promise<unknown>][] = [
    ['runs', () => expireRuns(n)],
    ['sessions', () => expireSessions(n)],
    ['audit', () => expireAudit(n)],
    ['policy_log', () => expirePolicyLog(n)],
    ['logs', () => expireLogs(dir, n.now)],
    ['temp', () => emptyTemp(dir, { log: p.log(), before: n.now - DAY_MS })],
    ['files', () => p.blobs().sweep(SWEEP_AGE_MS)],
  ];
  let failure: unknown;
  for (const [part, fn] of parts) {
    if (p.stopping()) return;
    try {
      await fn();
    } catch (e) {
      p.log().error('retention', e, { part });
      failure ??= e;
    }
  }
  p.log().info('retention.done', {
    ms: Math.round(p.clock.elapsed() - began),
    failed: failure !== undefined,
  });
  if (failure !== undefined) throw failure as Error;
}
