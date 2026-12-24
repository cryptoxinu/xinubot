import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tempStore } from '../support/temp-store.ts';

test('tx.savepoint', (t) => {
  const s = tempStore(t);
  const thread = s.thread();
  const events = (): string[] => s.store.readEvents({ after: 0, limit: 100 }).map((e) => e.type);
  const kept = events().length;
  s.store.tx((tx) => {
    tx.append({ type: 'system.paused', payload: { by: 'one' } });
    assert.throws(
      () =>
        tx.savepoint(() => {
          tx.prepare('UPDATE threads SET title = ? WHERE id = ?').run(['changed', thread]);
          tx.append({ type: 'system.resumed', payload: { by: 'two' } });
          throw new Error('on purpose');
        }),
      /on purpose/,
    );
    tx.savepoint(() => tx.append({ type: 'system.paused', payload: { by: 'three' } }));
  });
  assert.deepEqual(events().slice(kept), ['system.paused', 'system.paused']);
  const title = s.store.readTx(
    (r) => r.prepare('SELECT title FROM threads WHERE id = ?').get([thread])?.['title'],
  );
  assert.equal(title, 'A thread');
});
