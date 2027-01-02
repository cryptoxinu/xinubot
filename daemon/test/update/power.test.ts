import { test } from 'node:test';
import { EARLY, stopsOnTheWay } from './support/power.ts';

test('update.power: a stop at every step until the backup is made ends with the build before or with the new one, and with all data', (t) =>
  stopsOnTheWay(t, EARLY));
