import { test } from 'node:test';
import { killedAt } from './support/fills-killed.ts';

// A file for each point: it waits for minutes of the real clock, and one process holds one daemon.
test('pipeline.killed: killed at tracker_after_row, a mail is in the row once and on one card', (t) =>
  killedAt(t, 'tracker_after_row'));
