import type { Engine } from './engine.ts';
import { actionsWhere, readAction } from './rows.ts';

/** Ends what nobody has answered or sent in its time. It works while paused too. */
export function expireDue(e: Engine): void {
  const now = e.clock.now();
  const due = e.store.readTx((r) =>
    actionsWhere(r, "state IN ('proposed', 'approved') AND expires_at <= ?", [now]),
  );
  for (const { id } of due) {
    e.store.tx((t) => {
      if (['proposed', 'approved'].includes(readAction(t, id).state)) e.states.expire(t, id);
    });
  }
  const next = e.store.readTx((r) =>
    r.prepare("SELECT min(expires_at) AS at FROM actions WHERE state IN ('proposed', 'approved')").get(),
  )?.['at'];
  e.wakes.set('expiry', typeof next === 'number' ? next : null, () => e.queue.pulse());
}
