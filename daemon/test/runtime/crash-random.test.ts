import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { startService } from '../support/counting-service.ts';
import { inLanes } from '../support/fault-harness.ts';
import { type Case, LANES, killed, whole } from '../support/loop-crash.ts';
import { randomFrom, tempRoot } from '../support/temp-store.ts';

const KILLS = 100;

test(`crash.random_point: the loop is killed at ${KILLS} random writes and points, and nothing is lost or done twice`, async (t) => {
  const seed = Number(process.env['XINU_SEED'] ?? Date.now() % 1_000_000);
  console.log(`crash.random_point: seed ${seed}`);
  const random = randomFrom(seed);
  const parent = dirname(tempRoot(t));
  const port = await startService(t);
  const number = await whole(parent, port);
  const writes = number('writes');
  const points = number('points');
  assert.ok(writes > 300 && points > 100, `${writes} writes and ${points} points`);

  const at = (w: number, p: number): string =>
    random(2) === 0 ? `${random(2) === 0 ? 'before' : 'after'} ${1 + random(w)}` : `*:${1 + random(p)}`;
  const cases = Array.from({ length: KILLS }, (_, i): Case => ({
    name: `random ${i}`,
    // Every third one is killed again while it recovers or soon after.
    faults: i % 3 === 0 ? [at(writes, points), at(120, 40)] : [at(writes, points)],
    canLook: random(2) === 0,
  }));
  let kills = 0;
  await inLanes(LANES, cases, async (c) => {
    // First the wait and then the sum, as the lanes count side by side.
    const starts = await killed(parent, port, c);
    kills += starts.filter((s) => s.killed).length;
  });
  console.log(`crash.random_point: ${kills} kills over ${writes} writes and ${points} points`);
  assert.ok(kills >= KILLS * 0.7, `only ${kills} kills`);
});
