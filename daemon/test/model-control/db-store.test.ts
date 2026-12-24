import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SqliteSelectionStore } from '../../src/model-control/db-store.ts';
import { modelChoicesMigration } from '../../src/model-control/schema.ts';
import { StaleRevision } from '../../src/model-control/store.ts';
import type { Selection } from '../../src/model-control/types.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { tempStore } from '../support/temp-store.ts';

/** The real store with this lane's table added at the next free version (the tree has 0001–0008, so 9). */
const migrations = [...shippedMigrations(), modelChoicesMigration(9)];

const fixed = (model: string): Selection => ({ refs: [{ provider: 'anthropic', model }], mode: 'fixed' });
const balanced: Selection = {
  refs: [
    { provider: 'anthropic', model: 'claude-sonnet-5-6' },
    { provider: 'openai', model: 'gpt-6-3' },
  ],
  mode: 'balanced',
  headroomPct: 10,
};

test('model-control.db-store: an unset scope reads null, and revision starts at 0', (t) => {
  const { store, clock } = tempStore(t, { migrations });
  const sel = new SqliteSelectionStore(store, clock);
  assert.equal(sel.read({ kind: 'thread', id: 'th-1', role: 'talk' }), null);
  assert.equal(sel.revision(), 0);
});

test('model-control.db-store: an override is read back and bumps the revision', (t) => {
  const { store, clock } = tempStore(t, { migrations });
  const sel = new SqliteSelectionStore(store, clock);
  sel.override({ kind: 'thread', id: 'th-1', role: 'talk' }, fixed('claude-opus-5-6'));
  assert.deepEqual(sel.read({ kind: 'thread', id: 'th-1', role: 'talk' }), fixed('claude-opus-5-6'));
  assert.equal(sel.revision(), 1);
  // A different role or id is its own row, untouched.
  assert.equal(sel.read({ kind: 'thread', id: 'th-1', role: 'write_out' }), null);
  assert.equal(sel.read({ kind: 'thread', id: 'th-2', role: 'talk' }), null);
});

test('model-control.db-store: everyone and setBot write the right scope rows, with full Selection JSON', (t) => {
  const { store, clock } = tempStore(t, { migrations });
  const sel = new SqliteSelectionStore(store, clock);
  sel.everyone('talk', balanced);
  sel.setBot('assistant', 'vision', fixed('claude-sonnet-5-6'));
  assert.deepEqual(sel.read({ kind: 'everyone', role: 'talk' }), balanced, 'headroomPct survives the round-trip');
  assert.deepEqual(sel.read({ kind: 'bot', id: 'assistant', role: 'vision' }), fixed('claude-sonnet-5-6'));
  assert.equal(sel.revision(), 2);
});

test('model-control.db-store: null clears a row', (t) => {
  const { store, clock } = tempStore(t, { migrations });
  const sel = new SqliteSelectionStore(store, clock);
  const key = { kind: 'message', id: 'm-1', role: 'talk' } as const;
  sel.override(key, fixed('claude-opus-5-6'));
  sel.override(key, null);
  assert.equal(sel.read(key), null);
  assert.equal(sel.revision(), 2, 'both the set and the clear counted');
});

test('model-control.db-store: apply is all-or-nothing against a revision, and returns the exact inverse (A7)', (t) => {
  const { store, clock } = tempStore(t, { migrations });
  const sel = new SqliteSelectionStore(store, clock);
  sel.override({ kind: 'thread', id: 'th-1', role: 'talk' }, fixed('claude-opus-5-6'));
  const rev = sel.revision();
  const { inverse, revision } = sel.apply(rev, [
    { key: { kind: 'thread', id: 'th-1', role: 'talk' }, choice: fixed('claude-haiku-5-5') },
    { key: { kind: 'everyone', role: 'background' }, choice: balanced },
  ]);
  assert.equal(revision, rev + 1);
  assert.deepEqual(sel.read({ kind: 'thread', id: 'th-1', role: 'talk' }), fixed('claude-haiku-5-5'));
  assert.deepEqual(sel.read({ kind: 'everyone', role: 'background' }), balanced);
  // The inverse restores the prior state exactly: the first row back to opus, the second removed.
  sel.apply(sel.revision(), inverse);
  assert.deepEqual(sel.read({ kind: 'thread', id: 'th-1', role: 'talk' }), fixed('claude-opus-5-6'));
  assert.equal(sel.read({ kind: 'everyone', role: 'background' }), null);
});

test('model-control.db-store: apply against a stale revision throws and writes nothing', (t) => {
  const { store, clock } = tempStore(t, { migrations });
  const sel = new SqliteSelectionStore(store, clock);
  const previewed = sel.revision();
  sel.everyone('talk', fixed('claude-opus-5-6')); // another change lands first
  assert.throws(
    () => sel.apply(previewed, [{ key: { kind: 'thread', id: 'th-1', role: 'talk' }, choice: balanced }]),
    (e) => e instanceof StaleRevision,
  );
  assert.equal(sel.read({ kind: 'thread', id: 'th-1', role: 'talk' }), null, 'the stale apply wrote nothing');
});

test('model-control.db-store: a fresh store and a reopened one agree (durable rows and revision)', (t) => {
  const s = tempStore(t, { migrations });
  const before = new SqliteSelectionStore(s.store, s.clock);
  before.override({ kind: 'thread', id: 'th-1', role: 'talk' }, balanced);
  before.setBot('assistant', 'talk', fixed('claude-opus-5-6'));
  const rev = before.revision();
  s.reopen();
  const after = new SqliteSelectionStore(s.store, s.clock);
  assert.equal(after.revision(), rev, 'the revision survives a restart');
  assert.deepEqual(after.read({ kind: 'thread', id: 'th-1', role: 'talk' }), balanced);
  assert.deepEqual(after.read({ kind: 'bot', id: 'assistant', role: 'talk' }), fixed('claude-opus-5-6'));
});
