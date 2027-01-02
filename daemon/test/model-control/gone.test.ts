import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tempStore } from '../support/temp-store.ts';

test('gone: whoever deletes a talk or a message, what was chosen for it and the way back to it go too', (t) => {
  const s = tempStore(t);
  const [gone, kept] = [s.thread(), s.thread()];
  const device = s.newId('dev');
  s.raw((db) => {
    const choice = db.prepare(
      'INSERT INTO model_choices VALUES (?, ?, \'talk\', \'{"refs":[],"mode":"fixed"}\', 0, 0)',
    );
    const change = db.prepare(
      `INSERT INTO model_changes (id, state, scope_kind, scope_id, role, asked, steps, thread_id, card_id,
         created_at, updated_at) VALUES (?, 'applied', ?, ?, 'talk', '{}', ?, ?, ?, 0, 0)`,
    );
    const message = db.prepare(
      `INSERT INTO messages (id, thread_id, role, source, blocks, device_id, client_op_id, origin, created_at)
       VALUES (?, ?, 'owner', 'owner', '[]', ?, ?, 'owner', 0)`,
    );
    const step = (scope: string, id = ''): object => ({ scope, id, role: 'talk', before: null, after: null });
    for (const [n, thread] of [gone, kept].entries()) {
      const at = `${device}:op${n}`;
      message.run(s.newId('msg'), thread, device, `op${n}`);
      choice.run('thread', thread);
      choice.run('message', at);
      change.run(`t${n}`, 'thread', thread, JSON.stringify([step('thread', thread)]), thread, null);
      change.run(`m${n}`, 'message', at, JSON.stringify([step('message', at)]), null, null);
      change.run(
        ...([`e${n}`, 'everyone', ''] as const),
        ...([JSON.stringify([step('everyone'), step('thread', thread)]), thread, 'crd'] as const),
      );
    }
    const choices = (): unknown[] =>
      db
        .prepare('SELECT scope_kind, scope_id FROM model_choices ORDER BY scope_kind, rowid')
        .all()
        .map((r) => [r['scope_kind'], r['scope_id']]);
    db.exec('PRAGMA foreign_keys = ON');
    db.prepare('DELETE FROM messages WHERE thread_id = ?').run(gone);
    assert.deepEqual(choices(), [
      ['message', `${device}:op1`],
      ['thread', gone],
      ['thread', kept],
    ]);
    const ids = (): unknown[] =>
      db
        .prepare('SELECT id FROM model_changes ORDER BY id')
        .all()
        .map((r) => r['id']);
    assert.deepEqual(ids(), ['e0', 'e1', 'm1', 't0', 't1']);
    db.prepare('DELETE FROM threads WHERE id = ?').run(gone);
    assert.deepEqual(ids(), ['e0', 'e1', 'm1', 't1']);
    const all = JSON.stringify([
      db.prepare('SELECT * FROM model_choices').all(),
      db.prepare('SELECT * FROM model_changes').all(),
    ]);
    assert.ok(!all.includes(gone), all);
    assert.ok(all.includes(kept));
    const [mine] = db.prepare("SELECT steps, thread_id, card_id FROM model_changes WHERE id = 'e0'").all();
    assert.deepEqual(
      { ...mine },
      { steps: JSON.stringify([step('everyone')]), thread_id: null, card_id: null },
    );
  });
});
