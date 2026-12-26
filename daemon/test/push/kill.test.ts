import assert from 'node:assert/strict';
import { test } from 'node:test';
import { putCard, question } from '../support/cards.ts';
import { PUSH_SECRET } from '../support/fake-push.ts';
import { pushLab } from '../support/push-lab.ts';

test('push: what was committed just before a kill is told after the next start, and nothing twice', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  putCard(x.g, thread, question('Before?'));
  await x.told(1);
  const run = x.run(thread);
  // The process ends between the commit of these and the row of their pushes.
  const seen = x.g.rows("SELECT value FROM meta WHERE key = 'push_seen'")[0]?.['value'];
  x.secret.text = null;
  putCard(x.g, thread, question('In the middle?'));
  x.ends(run, 'Done just then.');
  x.g.host.store.tx((t2) => {
    t2.prepare("DELETE FROM pushes WHERE state = 'waiting'").run([]);
    t2.prepare("UPDATE meta SET value = ? WHERE key = 'push_seen'").run([String(seen)]);
  });
  x.secret.text = PUSH_SECRET;
  await x.g.restart();
  await x.g.host.need('push');
  const said = await x.told(3);
  assert.deepEqual(said.map((s) => s.body).sort(), ['Before?', 'Done just then.', 'In the middle?']);
});
