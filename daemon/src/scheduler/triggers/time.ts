import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { type TimeTrigger, followsOwner } from '../automation.ts';
import { type Firing as DueTime, decide, moved, nextFiring } from '../missed.ts';
import type { Firing } from '../occurrences.ts';
import type { Parts } from '../parts.ts';
import { timesOf } from '../registries.ts';
import { NONE } from '../../tools/labels.ts';
import type { TriggerSource } from './port.ts';

type Next = { next: { at: number; key: string; zone: string } | null };
const from = (next: DueTime | null): Next => ({
  next: next === null ? null : { at: next.at, key: next.key, zone: next.zone },
});

/** A time in a group. One alone is the scheduler's own. */
export function timeSource(p: Pick<Parts, 'store' | 'clock'>): TriggerSource<TimeTrigger> {
  return {
    everyMinutes: () => null,
    check(r, w) {
      // One that stands there already may be over, while the others of its group go on.
      const isThere = r.prepare(
        "SELECT 1 AS n FROM watches WHERE bot = ? AND automation = ? AND source = 'time'",
      );
      if (isThere.get([w.bot, w.slug]) !== undefined) return;
      if (nextFiring(w.trigger, ownerZone(r), p.clock.now()) === null)
        throw new XinuError('invalid_argument', 'that time is over, or never comes', { field: 'trigger' });
    },
    begin: (r, w) => from(nextFiring(timesOf(w.a, w.trigger), ownerZone(r), p.clock.now())),
    nextAt: (_, state) => (state as Next).next?.at ?? null,
    poll(w, state) {
      const { next } = state as Next;
      if (next === null) return Promise.resolve({ firings: [], state: from(null) });
      const now = p.clock.now();
      const owner = p.store().readTx(ownerZone);
      const due =
        followsOwner(w.trigger) && next.zone !== owner
          ? moved(timesOf(w.a, w.trigger), next, owner, now)
          : next;
      if (due === null || due.at > now) return Promise.resolve({ firings: [], state: from(due) });
      const m = decide({ ...w.a, trigger: w.trigger }, due, owner, now);
      const over = (f: DueTime): Firing => ({ key: f.key, dueAt: f.at, over: 'missed', labels: NONE });
      return Promise.resolve({
        firings: [
          ...(m.run === undefined ? [] : [{ key: m.run.key, labels: NONE }]),
          ...[...m.folded, ...m.skipped].map(over),
        ],
        state: from(m.next),
      });
    },
  };
}
