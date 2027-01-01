import assert from 'node:assert/strict';
import type { SchedulerLab } from '../../daemon/test/support/scheduler-lab.ts';

/** Between boots, make SQLite itself reject the next input. This limits just this fixture connection. */
export async function diskFull(b: SchedulerLab['b']) {
  await b.crash((db) => {
    db.exec('PRAGMA max_page_count=1');
    const add = db.prepare('INSERT INTO meta(key,value,created_at) VALUES(?,?,?)');
    assert.throws(
      () => {
        db.exec('BEGIN IMMEDIATE');
        add.run('month-input-name', 'Check the next delivery', b.clock.now());
        add.run('month-input-detail', 'x'.repeat(2 * 1024 * 1024), b.clock.now());
        db.exec('COMMIT');
      },
      { errcode: 13 },
    ); // SQLITE_FULL rolls back the entire transaction.
  });
  assert.deepEqual(
    b.read((r) => r.prepare("SELECT key FROM meta WHERE key LIKE 'month-input-%'").all([])),
    [],
  );
}
