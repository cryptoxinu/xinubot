import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Choice, ModelRef } from '../../src/model-control/contracts.ts';
import { applyEveryone, previewEveryone } from '../../src/model-control/everyone.ts';
import { InMemorySelectionStore } from '../../src/model-control/store.ts';

const gpt: ModelRef = { provider: 'openai', model: 'gpt-6-3' };
const sonnet: ModelRef = { provider: 'anthropic', model: 'claude-sonnet-5-6' };
const newChoice: Choice = { refs: [sonnet], mode: 'fixed' };
const bots = (): string[] => ['assistant', 'scheduler', 'writer'];

test('model-control.everyone: preview lists exactly the bots that change', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
    { key: { kind: 'bot', id: 'writer', role: 'talk' }, choice: { refs: [sonnet], mode: 'fixed' } },
  ]);
  // keepPerBot: 'writer' keeps sonnet (no change); 'assistant' and 'scheduler' follow the new default.
  const plan = previewEveryone('talk', newChoice, { keepPerBot: true }, { bots, store });
  assert.deepEqual(
    plan.changes.map((c) => c.bot).sort(),
    ['assistant', 'scheduler'],
    'only bots without their own choice change',
  );
  for (const c of plan.changes) assert.deepEqual(c.from, gpt);
});

test('model-control.everyone: without keepPerBot every bot moves to the new default', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
    { key: { kind: 'bot', id: 'writer', role: 'talk' }, choice: { refs: [sonnet], mode: 'fixed' } },
  ]);
  // writer already resolves to sonnet, so it does not "change"; the other two do.
  const plan = previewEveryone('talk', newChoice, { keepPerBot: false }, { bots, store });
  assert.deepEqual(plan.changes.map((c) => c.bot).sort(), ['assistant', 'scheduler']);
});

test('model-control.everyone: apply is one step and undo restores the prior state exactly', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
    { key: { kind: 'bot', id: 'writer', role: 'talk' }, choice: { refs: [sonnet], mode: 'balanced' } },
  ]);
  const before = store.snapshot();
  const plan = previewEveryone('talk', newChoice, { keepPerBot: false }, { bots, store });
  const { undo } = applyEveryone(plan, { keepPerBot: false }, { bots, store });

  assert.deepEqual(store.read({ kind: 'everyone', role: 'talk' }), newChoice, 'the everyone default is set');
  assert.equal(
    store.read({ kind: 'bot', id: 'writer', role: 'talk' }),
    null,
    'the per-bot choice is cleared',
  );

  undo();
  assert.deepEqual(
    store.snapshot(),
    before,
    'undo restores the everyone default and the per-bot choice exactly',
  );
});

test('model-control.everyone: keepPerBot leaves per-bot choices in place', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'bot', id: 'writer', role: 'talk' }, choice: { refs: [sonnet], mode: 'fixed' } },
  ]);
  const plan = previewEveryone('talk', newChoice, { keepPerBot: true }, { bots, store });
  applyEveryone(plan, { keepPerBot: true }, { bots, store });
  assert.deepEqual(
    store.read({ kind: 'bot', id: 'writer', role: 'talk' }),
    { refs: [sonnet], mode: 'fixed' },
    'the writer keeps its own choice',
  );
});
