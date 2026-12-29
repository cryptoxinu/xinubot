import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Reader } from '../../src/engine/rows.ts';
import { overtakenAsks } from '../../src/scheduler/beside.ts';

/** The runs of one automation that wait for the owner, the oldest first, each with what it needs. */
function waiting(t: { after(fn: () => void): void }, kind: 'cron' | 'event', needs: string[]): string[] {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE occurrences (id TEXT, bot TEXT, automation TEXT, run_id TEXT, state TEXT, due_at INTEGER);
    CREATE TABLE runs (id TEXT, state TEXT, needs TEXT)`);
  needs.forEach((need, n) => {
    db.prepare("INSERT INTO occurrences VALUES (?, 'primary', 'shop', ?, 'running', ?)").run(
      `o${n}`,
      `r${n}`,
      n,
    );
    db.prepare("INSERT INTO runs VALUES (?, 'needs_owner', ?)").run(`r${n}`, need);
  });
  const r = { prepare: (sql: string) => ({ all: () => db.prepare(sql).all() }) } as unknown as Reader;
  return overtakenAsks(r, () => ({ kind }) as never);
}

test('beside.newer: of a clock the last of each kind counts, and what came by itself keeps each until there is no room', (t) => {
  assert.deepEqual(waiting(t, 'cron', ['approval', 'approval']), ['r0']);
  assert.deepEqual(waiting(t, 'cron', ['question', 'approval']), [], 'a yes takes the place of no question');
  assert.deepEqual(waiting(t, 'cron', ['question', 'approval', 'question', 'approval']), ['r0', 'r1']);
  assert.deepEqual(waiting(t, 'event', ['approval', 'question', 'question']), []);
  const many = (n: number): string[] => Array.from({ length: n }, () => 'question');
  assert.deepEqual(waiting(t, 'event', many(19)), []);
  assert.deepEqual(waiting(t, 'event', many(20)), ['r0'], 'or its next time would never come');
});
