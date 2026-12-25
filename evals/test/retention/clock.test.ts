import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { UsageReport } from '../../../daemon/src/engine/types.ts';
import { USED } from '../../src/usage.ts';
import { calls, says } from '../../src/world/story.ts';
import { type World, newWorld } from '../../src/world/world.ts';

const DAY_MS = 24 * 60 * 60_000;
const LOADED_MICRO = 5_000_000;

/** Noon of the next 26th, so that a month ends within the first eight days whichever month it is. */
function noonOfThe26th(now: number): number {
  const at = new Date(now);
  at.setHours(12, 0, 0, 0);
  if (at.getTime() < now) at.setDate(at.getDate() + 1);
  while (at.getDate() !== 26) at.setDate(at.getDate() + 1);
  return at.getTime();
}

/**
 * The Mac was off until the day before, and then a night like any other passes. The first of the two nights only looks at
 * the clock: after so long a time it takes nothing (CHANGES 573).
 */
async function comesTo(w: World, at: number): Promise<void> {
  for (const moment of [at - DAY_MS, at]) {
    await w.later(moment - w.clock.now());
    await w.sees('the night has ended', async () => {
      const [last] = await w.rows("SELECT value FROM meta WHERE key = 'retention_at'");
      return Number(last?.['value'] ?? 0) >= moment;
    });
  }
  // The other jobs of that night, and memory's.
  await w.passes(0);
}

test("retention.clock: at 8, 31 and 400 days the logs and the detail go, each month keeps its totals, and the costs still add up over a month's end", async (t) => {
  const turns = [calls('fixture_read', { op: 'read' }), says('Nothing new.'), says('Still nothing.')];
  const w = await newWorld(t, { turns, mail: 'Lunch is at noon.' });
  const count = async (sql: string): Promise<number> =>
    Number((await w.one(`SELECT count(*) AS n FROM ${sql}`))['n']);
  const costOf = async (): Promise<number> => Number((await w.one(USED))['cost_micro']);
  const report = async (): Promise<UsageReport> =>
    (await w.phone.call('GET', '/usage')) as unknown as UsageReport;

  const start = noonOfThe26th(w.clock.now());
  await w.later(start - w.clock.now());
  const entry = { kind: 'credit', provider: 'fake', loadedMicro: LOADED_MICRO };
  await w.phone.change('POST', '/prices', { entry });
  const first = await w.ask('Is there any mail?');
  await w.runIs(first, 'succeeded');
  // Memory begins to read a moment after the answer, so "nothing is held" does not say yet that it has read.
  await w.passes(0);
  const firstCost = await costOf();
  const steps = await count('steps');
  assert.ok(firstCost > 0 && steps > 1);
  const logs = ['daemon.20270101.log', 'egress.jsonl'].map((name) => join('logs', name));
  mkdirSync(join(w.root, 'logs'), { recursive: true });
  for (const name of logs) writeFileSync(join(w.root, name), '{}\n');

  /** What the owner sees of money, against what was asked and what the provider counted. Gives all that was spent. */
  const addsUp = async (beforeTheMonth: number): Promise<number> => {
    const { stored, stated } = await w.counted();
    assert.deepEqual(stored, stated, 'no token is lost where the detail of a month went');
    const cost = await costOf();
    const inMonth = cost - beforeTheMonth;
    const seen = await report();
    const month = seen.limits.find((l) => l.limit === 'month');
    const sums = [seen.byBot, seen.byProvider].map((all) => all.reduce((n, x) => n + x.costMicro, 0));
    assert.deepEqual([month?.spentMicro, ...sums], [inMonth, inMonth, inMonth]);
    assert.deepEqual(seen.credits, [
      { provider: 'fake', loadedMicro: LOADED_MICRO, leftMicro: LOADED_MICRO - cost },
    ]);
    return cost;
  };
  assert.equal(await addsUp(0), firstCost);

  await comesTo(w, start + 8 * DAY_MS);
  assert.deepEqual(
    logs.filter((name) => w.files().has(name)),
    [],
    'the logs have seven days',
  );
  assert.equal(await count('steps'), steps, 'the detail of a run has thirty');
  assert.equal(await count('usage_months'), 0);
  // Another month runs by now. Memory read the first conversation once more when it had come to rest, so this one run has
  // costs in both.
  const reread = (await addsUp(firstCost)) - firstCost;
  assert.ok(reread > 0);
  await w.runIs(await w.ask('And today?'), 'succeeded');
  await w.passes(0);
  assert.ok((await addsUp(firstCost)) > firstCost + reread);
  const messages = await w.rows('SELECT * FROM messages ORDER BY rowid');

  await comesTo(w, start + 31 * DAY_MS);
  // One step stays as the mark of the conversation.
  assert.ok((await count(`steps WHERE run_id = '${first}'`)) <= 1);
  const [left] = await w.rows('SELECT sum(cost_micro) AS cost FROM usage WHERE run_id = ?', first);
  assert.equal(left?.['cost'], reread, 'what it cost in the month that runs still has its row');
  assert.equal(await count('(SELECT DISTINCT month FROM usage_months)'), 1);
  const all = await addsUp(firstCost);

  await comesTo(w, start + 400 * DAY_MS);
  assert.equal(await count('usage'), 0);
  const months = await w.rows(
    'SELECT month, sum(cost_micro) AS cost FROM usage_months GROUP BY month ORDER BY month',
  );
  assert.deepEqual(
    months.map((m) => Number(m['cost'])),
    [firstCost, all - firstCost],
  );
  assert.equal(await addsUp(all), all);
  assert.deepEqual(await w.rows('SELECT * FROM messages ORDER BY rowid'), messages);
  const chain = await w.one("SELECT last_result FROM system_jobs WHERE name = 'policy.audit_chain'");
  assert.equal(chain['last_result'], 'done');
  assert.ok(!w.lines().some((l) => l.includes('policy.audit_chain')), 'the chain of the audit log is whole');
});
