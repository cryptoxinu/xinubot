import { test } from 'node:test';
import { LATE, stopsOnTheWay } from './support/power.ts';

test('update.power: a stop at every step from the pause on ends with the build before or with the new one, and with all data', (t) =>
  stopsOnTheWay(t, LATE));
