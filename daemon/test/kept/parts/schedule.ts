import assert from 'node:assert/strict';
import { until } from '../../support/model-lab.ts';
import type { Part, World } from '../part.ts';

/** Of half past three at night, which passes while the Mac of a kept installation is off. */
const JOB = 'backup-nightly';
const row = ({ d }: World): Record<string, unknown> | undefined =>
  d.rows('SELECT next_due_at, last_run_at FROM system_jobs WHERE name = ?', JOB)[0];

/** Work that fell due while all was off is done once. What the owner planned is in `automations`. */
export const schedule: Part = {
  ...{ name: 'schedule', letter: 'e' },
  put(w) {
    return Promise.resolve({ due: Number(row(w)?.['next_due_at']) });
  },
  async tries(w, { due }) {
    assert.ok(Number(due) < w.d.host.clock.now(), 'the kept installation is opened before its time');
    // Both change in one step, when the work begins.
    await until('the next night', () => Number(row(w)?.['next_due_at']) > w.d.host.clock.now());
    assert.ok(Number(row(w)?.['last_run_at'] ?? 0) >= Number(due), 'the work of a night was left out');
    await w.d.host.port('backupService').idle();
    assert.equal(w.d.lines.filter((l) => l.includes('backup.done')).length, 1, 'it was done more than once');
  },
};
