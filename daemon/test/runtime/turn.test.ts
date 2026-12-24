import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calls, loopLab, says } from '../support/loop-lab.ts';
import { fakeTool, words } from '../support/tool-start.ts';

test('turn: a message is answered, with a tool call on the way', async (t) => {
  const notes = fakeTool('notes', { read: { does: () => words('milk and bread') } });
  const x = await loopLab(
    t,
    [calls({ name: 'notes', args: { op: 'read', text: 'list' } }), says('You need milk and bread.')],
    { tools: [notes] },
  );
  x.policy.allow('notes.read');
  const thread = x.thread();
  const run = await x.ask(thread, 'What do I need?');
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(9).join(''));
  x.script.check();
  assert.deepEqual(
    x.messages(thread).map((m) => [m.role, m.text]),
    [
      ['owner', 'What do I need?'],
      ['bot', 'You need milk and bread.'],
    ],
  );
  assert.equal(x.deltas.map((d) => d.text).join(''), 'You need milk and bread.');
  assert.equal(notes.ran.length, 1);
});
