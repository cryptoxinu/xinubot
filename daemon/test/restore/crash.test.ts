import { test } from 'node:test';
import { crashMatrix } from '../support/restore-crash.ts';

test('restore.crash_matrix: killed before each step and before any file goes into place, it ends in the same state', (t) =>
  crashMatrix(t, 'before'));
