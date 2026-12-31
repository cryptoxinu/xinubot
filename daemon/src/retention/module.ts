import { registerSystemJob } from '../engine/module.ts';
import type { DaemonModule } from '../host.ts';
import type { DataDir } from '../store/datadir.ts';
import { emptyTemp } from '../store/temp.ts';
import { expireOffers } from '../tasks/compare/store.ts';
import { expirePace } from '../tasks/sites/pace.ts';
import { spendCalls } from './calls.ts';
import { expireLogs } from './logs.ts';
import { type NightParts, agedBefore, nightOf, noteNight } from './night.ts';
import { expireAudit, expirePlans, expirePolicyLog, expireSessions } from './rows.ts';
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
    requires: ['blobs', 'actionPurge', 'toolRegistry'],
    wire(h) {
      const p: NightParts = {
        ...{ clock: h.clock, log: () => h.log, store: () => h.store, blobs: () => h.port('blobs') },
        ...{ actionPurge: () => h.port('actionPurge'), tools: () => h.port('toolRegistry') },
        ...{ stopping: () => stopped },
      };
      registerSystemJob('retention', 'daily@04:40', () => (working = expire(p, o.dir)));
    },
    async stop() {
      stopped = true;
      await working.catch(() => undefined);
    },
  };
}

const LOG_DAYS = 7;

/** Each part by itself, so that one that fails holds up no other. */
export async function expire(p: NightParts, dir: DataDir): Promise<void> {
  const n = nightOf(p);
  const began = p.clock.elapsed();
  const parts: [string, () => Promise<unknown>][] = [
    // It goes by what is over and not by the clock.
    ['calls', () => spendCalls(p)],
  ];
  if (n !== null)
    parts.push(
      ['runs', () => expireRuns(n)],
      ['sessions', () => expireSessions(n)],
      ['audit', () => expireAudit(n)],
      ['policy_log', () => expirePolicyLog(n)],
      ['task_runs', () => Promise.try(() => expirePlans(n))],
      [
        'task_offers',
        () => Promise.try(() => p.store().tx((t) => void expireOffers(t, p.blobs(), p.clock.now()))),
      ],
      ['site_pace', () => Promise.try(() => p.store().tx((t) => void expirePace(t, p.clock.now())))],
      ['logs', () => expireLogs(dir, { log: p.log(), before: agedBefore(n, LOG_DAYS) })],
      ['temp', () => emptyTemp(dir, { log: p.log(), before: agedBefore(n, 1) })],
      ['files', () => p.blobs().sweep(p.clock.now() - agedBefore(n, 1))],
    );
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
  if (n !== null) noteNight(p, n.now, n.last);
  p.log().info(n === null ? 'retention.waits' : 'retention.done', {
    ms: Math.round(p.clock.elapsed() - began),
    failed: failure !== undefined,
  });
  if (failure !== undefined) throw failure as Error;
}
