import { ownerZone } from '../engine/zone.ts';
import { dayIn } from '../memory/dates.ts';
import type { PurgePlace } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { ALL_NUMBERS } from './kinds.ts';

/** The days of the owner's own numbers. They go all together, and no word is ever looked for among them. */
export function healthPlace(store: () => Store): PurgePlace {
  return {
    name: 'health_days.value',
    find: () => Promise.resolve([]),
    remove(refs, tombstoneId) {
      if (refs.includes(ALL_NUMBERS))
        store().tx((t) => {
          const row = t.prepare('SELECT created_at FROM tombstones WHERE id = ?').get([tombstoneId]);
          if (row === undefined) return;
          // Done again after a crash, it leaves what came for the days since.
          t.prepare('DELETE FROM health_days WHERE day <= ?').run([
            dayIn(Number(row['created_at']), ownerZone(t)),
          ]);
        });
      return Promise.resolve();
    },
  };
}
