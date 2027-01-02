import { test } from 'node:test';
import { ACTS, stopEverywhere, stopsAt } from '../support/calendar-stops.ts';

for (const [name, act] of Object.entries(ACTS))
  test(`calendar.write_once, stopped at every step, ${name} happens once at the most: microsoft`, async (t) =>
    stopEverywhere(await stopsAt(t, 'microsoft'), act));
