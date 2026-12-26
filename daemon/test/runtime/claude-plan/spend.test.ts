import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TurnSpend } from '../../../src/runtime/claude-plan/spend.ts';

test('claude-plan.spend: each turn books one plan_turn at owner-zero cost', () => {
  const spend = new TurnSpend();
  const bill = spend.turn({ totalCostUsd: 0.1 });
  assert.equal(bill.unit, 'plan_turn');
  assert.equal(bill.count, 1);
  assert.equal(bill.costMicro, 0, 'the owner pays the plan nothing for an included turn');
});

test('claude-plan.spend: the per-turn estimate is the delta of the cumulative total, not the raw total (A7)', () => {
  const spend = new TurnSpend();
  assert.equal(spend.turn({ totalCostUsd: 0.1 }).estimatedMicro, 100_000, 'first turn: 0.10');
  assert.equal(spend.turn({ totalCostUsd: 0.3 }).estimatedMicro, 200_000, 'second turn: 0.30 - 0.10 = 0.20');
  assert.equal(spend.turn({ totalCostUsd: 0.35 }).estimatedMicro, 50_000, 'third turn: 0.05');
});

test('claude-plan.spend: a resume that resets the cumulative baseline does not report a negative or inflated turn', () => {
  const spend = new TurnSpend();
  spend.turn({ totalCostUsd: 0.5 }); // first session reached 0.50
  // A resume starts a fresh query() whose cumulative total begins low again.
  const afterResume = spend.turn({ totalCostUsd: 0.02 });
  assert.equal(
    afterResume.estimatedMicro,
    20_000,
    'the baseline resets, so the turn is its own 0.02, not negative',
  );
  assert.equal(
    spend.turn({ totalCostUsd: 0.05 }).estimatedMicro,
    30_000,
    'and the next delta follows the new baseline',
  );
});
