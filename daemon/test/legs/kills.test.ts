import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startService } from '../support/counting-service.ts';
import { inLanes } from '../support/fault-harness.ts';
import { type Case, LANES, killed, run, whole } from '../support/loop-crash.ts';
import { randomFrom, tempRoot } from '../support/temp-store.ts';

const KILLS = 100;
/** One turn with its calls, and the next one meets the end. */
const LEG_STEPS = 5;
const BOUNDARY = ['checkpoint', 'leg'].flatMap((p) => [`before_${p}_commit`, `after_${p}_commit`]);

/** One row, one checkpoint and one line for each leg, whatever was killed. What was done twice is checked already. */
function checkLegs(db: DatabaseSync): void {
  const all = (sql: string): Record<string, unknown>[] => db.prepare(sql).all();
  const legs = all(
    `SELECT l.run_id, l.leg, l.ended_by, l.checkpoint_digest, r.leg AS present,
       (SELECT count(*) FROM events e WHERE e.type = 'run.leg' AND json_extract(e.payload, '$.runId') = l.run_id
          AND json_extract(e.payload, '$.leg') = l.leg) AS lines
     FROM run_legs l JOIN runs r ON r.id = l.run_id ORDER BY l.run_id, l.leg`,
  );
  assert.ok(legs.length > 0);
  let before: unknown = null;
  let n = 0;
  for (const l of legs) {
    const what = JSON.stringify(l);
    n = l['run_id'] === before ? n + 1 : 1;
    before = l['run_id'];
    assert.equal(l['leg'], n, what);
    assert.notEqual(l['ended_by'], null, what);
    const isLast = l['leg'] === l['present'];
    assert.equal(l['ended_by'] === 'end' || l['checkpoint_digest'] !== null, true, what);
    assert.ok(isLast || l['checkpoint_digest'] !== null, what);
    // The last leg may have a line of its own for its checkpoint, and has one for the end.
    if (!isLast) assert.equal(l['lines'], 1, what);
  }
  const twice = all(
    `SELECT r.id, (SELECT count(*) FROM messages m WHERE m.run_id = r.id AND m.role = 'system'
        AND json_extract(m.blocks, '$[#-1].checkpoint') = 1) AS written,
       (SELECT count(*) FROM run_legs l WHERE l.run_id = r.id AND l.checkpoint_digest IS NOT NULL) AS legs
     FROM runs r`,
  ).filter((r) => r['written'] !== r['legs']);
  assert.deepEqual(twice, []);
  assert.deepEqual(
    all("SELECT id FROM cards WHERE state = 'open' AND kind = 'notice' AND body LIKE '%long_work_waits%'"),
    [],
  );
}

test(`legs.kills: ${KILLS} kills around and inside the boundary leave one leg, one checkpoint and nothing done twice`, async (t) => {
  const seed = Number(process.env['XINU_SEED'] ?? Date.now() % 1_000_000);
  console.log(`legs.kills: seed ${seed}`);
  const random = randomFrom(seed);
  const parent = dirname(tempRoot(t));
  const port = await startService(t);
  const number = await whole(parent, port, LEG_STEPS);
  const about = { canLook: true, legSteps: LEG_STEPS };
  const each = BOUNDARY.flatMap((p) =>
    Array.from({ length: number(p) }, (_, i): Case => ({
      ...{ name: `${p} ${i + 1}`, faults: [`${p}:${i + 1}`], ...about },
    })),
  );
  assert.ok(each.length >= 8, `${each.length} cases: ${BOUNDARY.map(number).join()}`);
  // The rest at any write, so that some fall inside of a transaction, and some hit the start that comes after.
  const at = (writes: number): string => `${random(2) === 0 ? 'before' : 'after'} ${1 + random(writes)}`;
  const anywhere = Array.from({ length: Math.max(0, KILLS - each.length) }, (_, i): Case => ({
    ...{ name: `any ${i}`, ...about },
    faults: i % 3 === 0 ? [at(number('writes')), at(150)] : [at(number('writes'))],
  }));
  let kills = 0;
  await inLanes(LANES, [...each, ...anywhere], async (c) => {
    const starts = await killed(parent, port, c, checkLegs);
    kills += starts.filter((s) => s.killed).length;
  });
  console.log(`legs.kills: ${kills} kills in ${each.length + anywhere.length} cases`);
  assert.ok(kills >= KILLS * 0.7, `only ${kills} kills`);
});

test('legs.kills: no leg begins after a stop or a pause, when the daemon dies right behind it', async (t) => {
  const parent = dirname(tempRoot(t));
  const port = await startService(t);
  const cases = ['stop', 'pause'].flatMap((says) =>
    [...BOUNDARY, 'before_step_begin', 'after_ask_commit'].flatMap((p) =>
      [1, 2].map((n) => ({ says: `${says} ${p}`, name: `${says}-${p}-${n}` })),
    ),
  );
  let checked = 0;
  await inLanes(LANES, cases, async ({ says, name }) => {
    const root = join(parent, name, 'data');
    mkdirSync(join(parent, name), { recursive: true });
    const args = [port, name, String(Date.now())];
    const env = { XINU_CHILD_LEG_STEPS: String(LEG_STEPS) };
    try {
      const first = await run(root, args, null, { ...env, XINU_CHILD_SAYS: says });
      const [, id = '', legs] = first.said.find((l) => l.startsWith('stopped '))?.split(' ') ?? [];
      assert.ok(first.killed, `${name}: ${first.said.at(-1) ?? ''} ${first.errors.slice(-2_000)}`);
      const last = await run(root, args, null, env);
      assert.equal(last.code, 0, `${name}: ${last.said.at(-1) ?? ''} ${last.errors.slice(-2_000)}`);
      const db = new DatabaseSync(join(root, 'xinu.db'), { readOnly: true });
      try {
        const now = db
          .prepare(
            'SELECT state, (SELECT count(*) FROM run_legs WHERE run_id = runs.id) AS legs FROM runs WHERE id = ?',
          )
          .get(id);
        assert.deepEqual({ ...now }, { state: 'cancelled', legs: Number(legs) }, name);
      } finally {
        db.close();
      }
      checked += 1;
    } finally {
      rmSync(join(parent, name), { recursive: true, force: true });
    }
  });
  console.log(`legs.kills: ${checked} stops with a kill behind them`);
});
