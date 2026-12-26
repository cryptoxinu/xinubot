import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LimitName } from '../../../src/engine/types.ts';
import { DAY, type MandateLab, mandateLab, reserve } from '../../support/mandate-lab.ts';

const DOLLAR = 1_000_000;
const LIMITS = ['day', 'run', 'month', 'unattended_day'];
const texts = ({ p }: MandateLab, code: string): string[] =>
  p
    .cards('notice')
    .filter((c) => c.body['code'] === code)
    .map((c) => c.body['text'] as string);
/** What a restore does to the mandates and the money, and what the owner signs again then. */
async function restored(lab: MandateLab): Promise<void> {
  const { p } = lab;
  p.tx((t) => p.port('grants').suspendAll(t));
  for (const key of LIMITS) lab.limit(key, 100);
  p.tx((t) => (lab.m as unknown as { refresh(t: unknown): void }).refresh(t));
  const { waiting } = await lab.all();
  if (waiting.length > 0) await lab.confirm(...waiting.map((x) => lab.sign(x)));
}

test('budget.doubt: after a restore the notice says what is not known, and offers no more money', async (t) => {
  const lab = await mandateLab(t);
  const id = await lab.made();
  await restored(lab);
  const w = await lab.bound(id);
  assert.equal(reserve(w.ctx, DOLLAR).ok, false);
  const [said, ...more] = texts(lab, 'budget_reached');
  assert.match(said ?? '', /Since the restore nobody knows what was spent/);
  assert.doesNotMatch(said ?? '', /\$|reached/);
  assert.equal(more.length, 0);
  assert.equal((await lab.all()).waiting.length, 0, 'more would change nothing');
});

test('budget.doubt: under the limits of all bots, too, and a talk goes on with one notice', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  await restored(lab);
  const alone = await p.atWork({ attended: 0, source: 'automation' });
  const no = reserve(alone.ctx, 1);
  assert.deepEqual([no.ok, !no.ok && (no.limit satisfies LimitName)], [false, 'day']);
  const talk = await p.atWork({ thread: p.thread() });
  for (let i = 0; i < 3; i++) assert.equal(reserve(talk.ctx, DOLLAR).ok, true, 'the owner is there');
  assert.equal(texts(lab, 'spend_unsure').length, 1);
  assert.match(texts(lab, 'spend_unsure')[0] ?? '', /nobody knows what was spent/);
  const quietly = (c: typeof talk.ctx, stepId: string): boolean =>
    c.budget.quiet().reserve({ runId: c.run.id, stepId, attempt: 1, amountMicro: 1, priceVersion: 1 }).ok;
  assert.equal(quietly(talk.ctx, 'memory:1'), true, 'what the owner says there is read');
  assert.equal(quietly(alone.ctx, 'memory:2'), false);
  p.tx((x) => lab.m.reconciled(x));
  p.clock.set(DAY);
  const next = await p.atWork({ thread: p.thread(), attended: 0, source: 'automation' });
  assert.equal(reserve(next.ctx, 1).ok, true);
});
