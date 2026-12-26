import { test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import { VIENNA, davStart } from '../support/dav-start.ts';
import { ACTS, stopEverywhere } from './support/stops.ts';

for (const [name, act] of Object.entries(ACTS).filter(([, a]) => (a.there ?? 'own') === 'own'))
  // Nobody is invited from such a server (rule 34).
  if (name !== 'an invitation')
    test(`calendar.write_once, stopped at every step, ${name} happens once at the most: dav`, async (t) => {
      const { x, dav, home, connect } = await davStart(t);
      const account = await connect();
      await stopEverywhere(
        x,
        {
          account,
          // Nothing brings it back there.
          asks: act.op === 'delete',
          empty() {
            home.files.clear();
            home.version += 1;
          },
          put: () =>
            dav.put(home, 'lunch.ics', [`${VIENNA}20270119T100000`, 'DURATION:PT1H', 'SUMMARY:Lunch']),
          sent: () => dav.writes(),
          told: () => [],
          meet(fn) {
            const at = (when: string) => (one: { method: string }) =>
              fn === null ? Promise.resolve() : fn(`${when} ${one.method}`);
            [dav.before, dav.after] = [at('before'), at('after')];
            watchFaults(fn);
          },
        },
        act,
      );
    });
