import assert from 'node:assert/strict';
import { test } from 'node:test';
import { voicesStart } from '../support/voices-start.ts';

const TO_KARL = {
  channel: 'text',
  recipients: [{ handle: '+12125550101', kind: 'to' }],
  brief: 'the heating is out again',
};

test('drafts.taught: what the owner changed once is in the next draft, without a word and without a question', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Karl Berg', handles: ['+12125550101'], space: 'personal', audience: 'logistics' });
  x.writes("The heating's out again. Could somebody come by this week, please?");
  const d = await x.draft(TO_KARL, { space: 'personal' });
  assert.equal(d.voice, 'personal-logistics');
  assert.equal(x.card(d).body.voiceReason, 'logistics in Personal text');
  assert.match(x.card(d).body.text, /^Hi Karl,\n+The heating's out again\. .*\n+Thanks/s);
  const before = x.openCards('question').length;
  const e = await x.tap(d, {
    action: 'edit',
    rev: d.rev,
    text: "Heating's out again. Can you send someone this week",
  });
  assert.equal(e.rev, 2);
  assert.equal(x.openCards('question').length, before);
  x.writes("The tap's dripping. Can you send someone on Monday");
  const next = await x.draft(
    { ...TO_KARL, brief: 'the tap is dripping, Monday would suit' },
    { space: 'personal' },
  );
  assert.equal(x.card(next).body.text, "The tap's dripping. Can you send someone on Monday");
  assert.match(next.voiceReason, /as you changed the last one to them/);
  assert.match(x.wrote().user, /<corrected>/);
});
