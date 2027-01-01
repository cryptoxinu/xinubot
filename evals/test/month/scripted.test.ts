import { test } from 'node:test';
import { simulate } from '../../month/sim.ts';
test('month.sim: one owner, scripted work, no app', { timeout: 540000 }, (t) => simulate(t, true));
