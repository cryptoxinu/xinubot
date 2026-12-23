import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { cancelActive } from './cancel.ts';
import { GRACE_MS } from './lease.ts';
import { holdAll } from './owner-dispatch.ts';
import { isPaused, readAction } from './rows.ts';

const setPaused = (t: Tx, value: '0' | '1'): void =>
  void t.prepare("UPDATE meta SET value = ? WHERE key = 'paused'").run([value]);

/**
 * Stops everything (SEC-127). The barrier in memory comes first: a dispatch that has just committed reads it once more
 * before it calls the outside. When this resolves nothing goes out any more, and that stays so over a restart.
 */
export async function pause(e: Engine, by: string): Promise<void> {
  e.paused = true;
  const began = e.clock.now();
  e.store.tx((t) => {
    if (isPaused(t)) return;
    setPaused(t, '1');
    holdAll(e, t);
    audit(e, t, 'pause', by);
    t.append({ type: 'system.paused', payload: { by } });
  });
  const ended = Promise.all([cancelActive(e, 'pause'), e.effects.waitForEngines()]);
  await Promise.race([ended, e.sleep('pause', began + GRACE_MS - e.clock.now())]);
  e.wakes.clear('pause');
  leaveInFlight(e, 'pause');
  e.store.tx((t) => e.leases.endAll(t));
}

/** What the engine itself sends and has no answer yet. Its result is looked up after the resume. */
function leaveInFlight(e: Engine, reason: string): void {
  e.store.tx((t) => {
    for (const id of e.effects.enginesUnderWay())
      if (readAction(t, id).state === 'dispatched') e.states.unconfirm(t, id, reason, null);
  });
}

/** Sends nothing: what was held stays held until the owner says "Send now". */
export function resume(e: Engine, by: string): void {
  e.store.tx((t) => {
    if (!isPaused(t)) return;
    setPaused(t, '0');
    audit(e, t, 'resume', by);
    t.append({ type: 'system.resumed', payload: { by } });
  });
  e.paused = false;
  e.queue.pulse();
}

/** The switch works also when the audit log does not. */
function audit(e: Engine, t: Tx, kind: string, by: string): void {
  try {
    t.savepoint(() => e.audit.append(t, { kind, body: { by } }));
  } catch (error) {
    e.log.error('engine.audit', error);
    e.health.report(t, 'audit', 'critical', 'the record of what was done cannot be written');
  }
}
