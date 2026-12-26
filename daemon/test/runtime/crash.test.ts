import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { startService } from '../support/counting-service.ts';
import { inLanes } from '../support/fault-harness.ts';
import { type Case, LANES, killed, whole } from '../support/loop-crash.ts';
import { randomFrom, tempRoot } from '../support/temp-store.ts';

const REASONS = ['tool_calls', 'length', 'end'];
const KILLS = 100;

test('crash.each_point: killed at every commit of a request, an answer, a receipt, a wait and an end, the loop goes on with what follows', async (t) => {
  const parent = dirname(tempRoot(t));
  const port = await startService(t);
  const number = await whole(parent, port);
  const points = ['ask', 'answer', 'park', 'receipt', 'terminal'].flatMap((p) => [
    `before_${p}_commit`,
    `after_${p}_commit`,
  ]);
  assert.ok(number('after_park_commit') > 0, 'a call waits');
  const cases = points.flatMap((p) =>
    Array.from({ length: number(p) }, (_, i): Case => ({
      ...{ name: `${p} ${i + 1}`, faults: [`${p}:${i + 1}`], canLook: true },
    })),
  );
  assert.ok(cases.length >= 4 * 8, `${cases.length} cases`);
  let kills = 0;
  /** What the model had said last when the answer was stored and nothing had followed from it yet. */
  const last = new Set<string>();
  const each = async (c: Case): Promise<void> => {
    const [first] = await killed(parent, port, c);
    if (first?.killed !== true) return;
    kills += 1;
    if (c.name.startsWith('after_answer_commit')) last.add(first.said.at(-1) ?? '');
  };
  await inLanes(LANES, cases, each);
  console.log(`crash.each_point: ${kills} kills in ${cases.length} cases`);
  assert.ok(kills >= cases.length * 0.9, `only ${kills} kills`);
  // Conversations go on side by side, so which answer the third commit holds differs from start to start.
  const answers = cases.filter((c) => c.name.startsWith('after_answer_commit'));
  const missed = (): boolean => REASONS.some((reason) => !last.has(`answer ${reason}`));
  for (let again = 1; again <= 4 && missed(); again++)
    await inLanes(
      LANES,
      answers.map((c) => ({ ...c, name: `${c.name} again ${again}` })),
      each,
    );
  for (const reason of REASONS) assert.ok(last.has(`answer ${reason}`), reason);
});

test('crash.late_call: a call that had no time to begin is made again, and no send is left out', async (t) => {
  const parent = dirname(tempRoot(t));
  const port = await startService(t);
  const late = ['more-a'];
  // Killed before any answer is stored, so that no kill has cut the same call: the third in a row would end the run.
  const kills = ['before_ask_commit:1', 'after_ask_commit:1', 'before_answer_commit:1'];
  const cases = [[], ...kills.map((k) => [k])].map((faults, i): Case => ({
    ...{ name: `late ${i}`, faults, canLook: true, late },
  }));
  let begun = 0;
  await inLanes(LANES, cases, async (c) => {
    const starts = await killed(parent, port, c);
    begun += starts.flatMap((s) => s.said).filter((l) => l.startsWith('late ')).length;
  });
  assert.equal(begun, cases.length * late.length);
});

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
