import { test } from 'node:test';
import { simulate } from '../../month/sim.ts';
test('month.sim: one owner, no provider key', { timeout: 540000 }, (t) => simulate(t, false));
