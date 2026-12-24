import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRef } from '../../src/models/types.ts';
import type { Selection } from '../../src/model-control/types.ts';
import { applyEveryone, previewEveryone } from '../../src/model-control/everyone.ts';
import { InMemorySelectionStore, StaleRevision } from '../../src/model-control/store.ts';

const gpt: ModelRef = { provider: 'openai', model: 'gpt-6-3' };
const sonnet: ModelRef = { provider: 'anthropic', model: 'claude-sonnet-5-6' };
const newChoice: Selection = { refs: [sonnet], mode: 'fixed' };
const bots = (): string[] => ['assistant', 'scheduler', 'writer'];

test('model-control.everyone: preview lists exactly the bots that change (keepPerBot keeps a pinned bot)', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
    { key: { kind: 'bot', id: 'writer', role: 'talk' }, choice: { refs: [sonnet], mode: 'fixed' } },
  ]);
  const plan = previewEveryone('talk', newChoice, { keepPerBot: true }, { bots, store });
  assert.deepEqual(
    plan.changes.map((c) => c.bot).sort(),
    ['assistant', 'scheduler'],
    'only bots without their own choice change',
  );
  for (const c of plan.changes) assert.deepEqual(c.from, gpt);
});

test('model-control.everyone: a bot pinned at its space is not listed as changing (A7, one resolver)', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
    { key: { kind: 'space', id: 'ops', role: 'talk' }, choice: { refs: [sonnet], mode: 'fixed' } },
  ]);
  const spaceOf = (bot: string): string | undefined => (bot === 'scheduler' ? 'ops' : undefined);
  const plan = previewEveryone('talk', newChoice, { keepPerBot: false }, { bots, store, spaceOf });
  assert.deepEqual(
    plan.changes.map((c) => c.bot).sort(),
    ['assistant', 'writer'],
    'scheduler already resolves to its space pin, so it does not change',
  );
});

test('model-control.everyone: a change of only mode or order is listed, marked settingsOnly (A7)', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
  ]);
  const sameModelBalanced: Selection = { refs: [gpt], mode: 'balanced' };
  const plan = previewEveryone('talk', sameModelBalanced, { keepPerBot: false }, { bots, store });
  assert.equal(plan.changes.length, 3, 'all three bots take the new mode');
  for (const c of plan.changes) {
    assert.ok(c.settingsOnly, 'the first model is unchanged, only the mode');
    assert.deepEqual(c.from, gpt);
    assert.deepEqual(c.to, gpt);
  }
});

test('model-control.everyone: apply is one step and undo restores the prior state exactly', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
    { key: { kind: 'bot', id: 'writer', role: 'talk' }, choice: { refs: [sonnet], mode: 'balanced' } },
  ]);
  const before = store.snapshot();
  const plan = previewEveryone('talk', newChoice, { keepPerBot: false }, { bots, store });
  const { undo } = applyEveryone(plan, { store });

  assert.deepEqual(store.read({ kind: 'everyone', role: 'talk' }), newChoice, 'the everyone default is set');
  assert.equal(
    store.read({ kind: 'bot', id: 'writer', role: 'talk' }),
    null,
    'the per-bot choice is cleared',
  );

  assert.deepEqual(undo(), { done: true });
  assert.deepEqual(store.snapshot(), before, 'undo restores every touched row exactly');
});

test('model-control.everyone: apply is refused if the store moved on since the preview (StaleRevision)', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
  ]);
  const plan = previewEveryone('talk', newChoice, { keepPerBot: false }, { bots, store });
  store.setBot('assistant', 'talk', { refs: [sonnet], mode: 'fixed' }); // a concurrent edit bumps the revision
  assert.throws(() => applyEveryone(plan, { store }), StaleRevision);
});

test('model-control.everyone: undo is single-use and refuses after a later edit (A7)', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
  ]);
  const once = applyEveryone(previewEveryone('talk', newChoice, { keepPerBot: false }, { bots, store }), {
    store,
  });
  assert.deepEqual(once.undo(), { done: true });
  assert.deepEqual(once.undo(), { done: false, reason: 'already' }, 'a second undo does nothing');

  const twice = applyEveryone(
    previewEveryone('talk', { refs: [gpt], mode: 'balanced' }, { keepPerBot: false }, { bots, store }),
    { store },
  );
  store.setBot('writer', 'talk', { refs: [sonnet], mode: 'fixed' }); // a later edit moves the store on
  assert.deepEqual(twice.undo(), { done: false, reason: 'stale' }, 'undo will not clobber the later edit');
});

test('model-control.everyone: keepPerBot leaves per-bot choices in place', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'bot', id: 'writer', role: 'talk' }, choice: { refs: [sonnet], mode: 'fixed' } },
  ]);
  const plan = previewEveryone('talk', newChoice, { keepPerBot: true }, { bots, store });
  applyEveryone(plan, { store });
  assert.deepEqual(
    store.read({ kind: 'bot', id: 'writer', role: 'talk' }),
    { refs: [sonnet], mode: 'fixed' },
    'the writer keeps its own choice',
  );
});
