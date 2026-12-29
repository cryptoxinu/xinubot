import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { Tx } from '../../src/store/index.ts';
import { HOST_TABLES } from '../../src/store/host-tables.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { atWork, engineStart, rest } from '../support/engine-start.ts';

// The engine looks at its rows several times a turn. Plans say how it goes, and no test here looks at a clock.

/** What a pass of the engine asks while a run waits for an answer, and how the database goes about a statement. */
async function aPass(t: TestContext, ref = 'crd_none') {
  const x = await engineStart(t);
  const w = await atWork(x);
  await w.end({ state: 'needs_owner', needs: 'question', ref, until: x.clock.now() + 60_000 });
  assert.equal(x.run(w.run.id).state, 'needs_owner');

  const asked = new Set<string>();
  /** A transaction is known by its object, so that one is changed and not wrapped. */
  const noting = <R extends object>(r: R): R => {
    const { prepare } = r as unknown as Pick<Tx, 'prepare'>;
    return Object.assign(r, {
      prepare(sql: string): ReturnType<Tx['prepare']> {
        asked.add(sql);
        return prepare.call(r, sql);
      },
    });
  };
  const [readTx, tx] = [x.store.readTx.bind(x.store), x.store.tx.bind(x.store)];
  x.store.readTx = (fn) => readTx((r) => fn(noting(r)));
  x.store.tx = (fn) => tx((r) => fn(noting(r)));
  x.e.queue.pulse();
  await rest();

  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  for (const m of shippedMigrations()) db.exec(m.sql);
  db.exec(HOST_TABLES);
  const planOf = (sql: string): string[] =>
    db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map((p) => String(p['detail']));
  return { asked: [...asked], planOf };
}

test('plans: a pass of the engine goes through no run that is over', async (t) => {
  const { asked, planOf } = await aPass(t);
  // What waits, what is queued, what is overdue, when the next one is, and whose signed limit has not been read yet.
  const active = asked.filter((sql) => /\bFROM runs\b[^]*'(?:queued|needs_owner)'/.test(sql));
  assert.equal(active.length, 5, asked.join('\n'));
  for (const sql of active) {
    const plan = planOf(sql);
    assert.ok(
      plan.some((s) => s.includes('INDEX runs_active')),
      `${sql}\n${plan.join('\n')}`,
    );
    const walks = plan.filter((s) => /^SCAN runs\b/.test(s) && !/INDEX runs_(?:active|one_\w+)\b/.test(s));
    assert.deepEqual(walks, [], sql);
  }
});

test('plans: the look for an answered card goes through no old event of a talk', async (t) => {
  // A wait from before they named their cards.
  const { asked, planOf } = await aPass(t, 'stp_none');
  const [card, ...more] = asked.filter((sql) => sql.includes("'card.updated'"));
  assert.deepEqual([card === undefined, more], [false, []]);
  const plan = planOf(card ?? '').join('\n');
  assert.match(plan, /SEARCH events USING INTEGER PRIMARY KEY \(rowid>\?\)/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});

test('plans: a wait that names its card looks at that one alone', async (t) => {
  const { asked, planOf } = await aPass(t);
  const looks = asked.filter(
    (sql) => sql.includes("'card.updated'") || /\bFROM cards WHERE id = \?/.test(sql),
  );
  assert.equal(looks.length, 1, looks.join('\n'));
  assert.match(planOf(looks[0] ?? '').join('\n'), /^SEARCH cards USING INDEX \w+ \(id=\?\)$/);
});
