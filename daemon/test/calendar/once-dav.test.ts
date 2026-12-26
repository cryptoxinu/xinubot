import { test } from 'node:test';
import { OWN_ACTS, stopEverywhere, stopsAtDav } from '../support/calendar-stops.ts';

for (const [name, act] of OWN_ACTS)
  test(`calendar.write_once, stopped at every step, ${name} happens once at the most: dav`, async (t) =>
    stopEverywhere(await stopsAtDav(t, act), act));
