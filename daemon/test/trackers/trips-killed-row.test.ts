import { test } from 'node:test';
import { killedAt } from './support/trips-killed.ts';

// A file for each point: it waits for minutes of the real clock, and one process holds one daemon.
test('trips.killed: killed at tracker_after_row, a booking is one row on one card', (t) =>
  killedAt(t, 'tracker_after_row'));
