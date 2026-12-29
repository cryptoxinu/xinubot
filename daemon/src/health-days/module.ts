import type { Run } from '../engine/types.ts';
import { ownerZone } from '../engine/zone.ts';
import type { DaemonModule } from '../host.ts';
import { dayIn } from '../memory/dates.ts';
import { registerFacts } from '../policy/index.ts';
import { HEALTH_STAYS } from '../runtime/provider-check.ts';
import type { SqlDriver, Store } from '../store/index.ts';
import { daysIn } from './days.ts';
import { kindsNow, plus } from './kinds.ts';
import { healthPlace } from './purge.ts';
import { mountHealthDays } from './routes.ts';
import { saidOf } from './said.ts';
import { NUMBERS_TOOL, numbersTool } from './tool.ts';

declare module '../host.ts' {
  interface PortMap {
    /** What code says to a run that holds numbers from Apple Health, when no model may go on with them (R-642). */
    healthWords: (r: Pick<SqlDriver, 'prepare'>, run: Pick<Run, 'rootId'>) => string;
  }
}
const COMPARED_DAYS = 30;
const OFF = 'Apple Health is switched off here now, so I say nothing from it.';
const ALONE =
  'Only a model on your own host may read these numbers, and none can go on now. So this is all I can say. Whatever else you asked for is left out here: ask for it without these numbers, and any model answers.';

/** Four numbers a day from the owner's phone, off until they switch it on (R-642). */
export function healthDaysModule(): DaemonModule {
  return {
    name: 'health-days',
    core: false,
    requires: ['engine', 'toolRegistry'],
    wire(h) {
      const store = (): Store => h.store;
      mountHealthDays({ store, clock: h.clock, engine: () => h.port('engine') });
      h.extend('toolRegistry', (r) => {
        r.register(numbersTool(store));
      });
      // It reads what the host has, and reaches nobody.
      registerFacts(NUMBERS_TOOL, '*', []);
      h.extend('purger', (p) => {
        p.place(healthPlace(store));
      });
      h.provide('healthWords', (r, run) => {
        const kinds = kindsNow(r);
        if (kinds.length === 0) return OFF;
        const hasAsked = r
          .prepare(
            'SELECT 1 AS n FROM steps s JOIN runs x ON x.id = s.run_id WHERE x.root_id = ? AND s.tool = ? LIMIT 1',
          )
          .get([run.rootId, NUMBERS_TOOL]);
        if (hasAsked === undefined) return HEALTH_STAYS;
        const zone = ownerZone(r);
        const today = dayIn(h.clock.now(), zone);
        const days = daysIn(r, { from: plus(today, -COMPARED_DAYS), to: today });
        return [...kinds.map((kind) => saidOf(kind, days, { today, zone })), '', ALONE].join('\n');
      });
    },
  };
}
