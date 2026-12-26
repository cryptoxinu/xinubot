import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byHandOf } from '../../src/voices/card.ts';
import { voicesStart } from '../support/voices-start.ts';

test('draft.by_hand: only a text of Messages can be opened there, and any other text can be taken along', () => {
  assert.deepEqual(byHandOf('apple_messages', 'text'), { byHand: 'messages' });
  assert.deepEqual(byHandOf('telegram', 'text'), { byHand: 'copy' });
  for (const [kind, channel] of [
    ['mail', 'mail'],
    ['slack', 'slack'],
  ] as const)
    assert.deepEqual(byHandOf(kind, channel), {}, kind);
});

test('draft.by_hand: the card says it from the first text on, and after an edit too', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ben Castell', handles: ['+12125550112'], space: 'personal', audience: 'friend' });
  x.person({ name: 'Mira Holt', handles: ['mira@holt.example'], audience: 'customer' });
  x.writes('Sunday works, I bring the bread.');
  const d = await x.draft(
    { channel: 'text', recipients: [{ handle: '+12125550112', kind: 'to' }], brief: 'yes, sunday works' },
    { space: 'personal' },
  );
  assert.equal(x.card(d).body.byHand, 'messages');
  await x.tap(d, { action: 'edit', rev: 1, text: 'Sunday works! I bring the bread.' });
  const { rev, byHand } = x.card(d).body;
  assert.deepEqual([rev, byHand], [2, 'messages']);
  x.writes('Mira, the plan comes tomorrow.');
  const m = await x.draft({
    channel: 'mail',
    recipients: [{ handle: 'mira@holt.example', kind: 'to' }],
    brief: 'the plan comes tomorrow',
  });
  assert.equal('byHand' in x.card(m).body, false);
});
