import { test } from 'node:test';
import { crashMatrix } from '../support/restore-crash.ts';

test('restore.crash_matrix: killed after each step and after any file went into place, it ends in the same state', (t) =>
  crashMatrix(t, 'after'));
