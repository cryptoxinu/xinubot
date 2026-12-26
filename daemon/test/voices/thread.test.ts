import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ThreadRef } from '../../src/voices/types.ts';
import { accountId } from '../fakes/fixture-channel.ts';
import { type VoicesTest, voicesStart } from '../support/voices-start.ts';

const ANN = { handle: 'ann@lee.example', kind: 'to' };
const args = (more = {}) => ({
  channel: 'mail',
  brief: 'the plan comes tomorrow',
  subject: 'plan',
  recipients: [ANN],
  ...more,
});
const TEXT = "The plan's coming tomorrow. I'll send it over to you then.";
async function begin(t: Parameters<typeof voicesStart>[0]): Promise<VoicesTest> {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: [ANN.handle], audience: 'colleague' });
  x.writes(TEXT);
  return x;
}

test('drafts.rewrite_base: a bot writes the same draft again, and never over what the owner did meanwhile', async (t) => {
  const x = await begin(t);
  const thread = x.chat();
  const d = await x.draft(args(), { thread });
  x.writes("It's tomorrow. You'll have the plan by noon.");
  const again = args({ brief: 'the plan comes tomorrow by noon', replaces: { draftId: d.id, rev: 1 } });
  const e = await x.draft(again, { thread, said: 'Shorter please, and say by noon.' });
  assert.deepEqual([e.id, e.cardId, e.intentId, e.rev], [d.id, d.cardId, d.intentId, 2]);
  assert.match(await x.call(again, { thread }), /conflict/);
  assert.match(
    await x.call({ ...again, replaces: { draftId: d.id, rev: 2 } }),
    /not_found/,
    'from another chat',
  );
  // The owner edits while the model writes.
  x.writes(async () => {
    await x.tap(d, { action: 'edit', rev: 2, text: 'Noon tomorrow.' });
    return "It's tomorrow. You'll have it by noon then.";
  });
  assert.match(await x.call({ ...again, replaces: { draftId: d.id, rev: 2 } }, { thread }), /conflict/);
  assert.equal(x.card(d).body.text, 'Noon tomorrow.');
});

test('drafts.crash: a step that runs again after a crash finds its draft and makes no second one', async (t) => {
  const x = await begin(t);
  const d = await x.draft(args());
  await x.crash();
  assert.deepEqual([x.drafts().length, x.port('drafts').get(d.id).context.modelText], [1, TEXT]);
  const e = await x.tap(d, { action: 'edit', rev: 1, text: 'Plan tomorrow.' });
  await x.crash();
  assert.equal(x.card(e).body.text, 'Plan tomorrow.');
  assert.equal(x.count('SELECT count(*) FROM style_events'), 1);
});

test('drafts.thread_flags: what came into the thread meanwhile stands on the card when it is seen', async (t) => {
  const x = await begin(t);
  const at = x.clock.now();
  const messages = [{ id: 'm1', from: ANN.handle, at, text: 'When does the plan come?' }];
  const open = (n: string): ThreadRef =>
    x.channel.thread('mail', 'work', {
      conversation: n,
      subject: 'house',
      people: [],
      messages: [...messages],
    });
  const thread = open('c1');
  const d = await x.draft(args({ thread, subject: undefined }));
  assert.deepEqual(
    (await x.seen(d)).context.flags.filter((f) => f !== 'tainted' && f !== 'first_contact'),
    [],
  );
  const there = x.channel.threads.get('c1');
  there?.messages.push({ id: 'm2', from: ANN.handle, at: at + 1, text: 'And the key?' });
  const e = await x.seen(d);
  assert.ok(e.context.flags.includes('thread_moved'));
  assert.equal(x.card(e).body.notes?.filter((n) => n.flag === 'thread_moved').length, 1);
  there?.messages.push({ id: 'm3', from: null, at: at + 2, text: 'Tomorrow.' });
  const f = await x.seen(d);
  assert.deepEqual(
    [f.context.flags.includes('you_replied'), f.context.flags.includes('thread_moved')],
    [true, false],
  );
  assert.equal(x.card(f).body.text, TEXT);
  assert.equal(f.rev, 1);
  x.channel.down = true;
  const g = await x.seen(d);
  assert.match(g.context.notes.find((n) => n.flag === 'thread_moved')?.text ?? '', /could not be read/);
  x.channel.down = false;

  const second = await x.draft(args({ thread, subject: undefined }));
  assert.ok(second.context.flags.includes('other_draft'));
  assert.ok(x.port('drafts').get(d.id).context.flags.includes('other_draft'));
  assert.equal(x.card(second).body.grantMaySend, false);
  await x.tap(second, { action: 'discard', rev: second.rev });
  assert.ok(!x.port('drafts').get(d.id).context.flags.includes('other_draft'));
});

test('drafts.intent: one answer to one message is one intent, from wherever it was read', async (t) => {
  const x = await begin(t);
  const at = x.clock.now();
  const messages = [
    { id: 'm1', from: ANN.handle, at, text: 'When does the plan come?' },
    { id: 'm2', from: ANN.handle, at: at + 1, text: 'Hello?' },
    { id: 'm3', from: null, at: at + 2, text: 'Soon.' },
  ];
  const thread = x.channel.thread('mail', 'work', {
    conversation: 'c1',
    subject: 'house',
    people: [],
    messages,
  });
  const d = await x.draft(args({ thread, subject: undefined }));
  const e = await x.draft(args({ thread: { ...thread, messageId: 'm1' }, subject: undefined }));
  assert.equal(d.intentId, `item:mail:${accountId('mail', 'work')}:c1:m2`);
  assert.equal(e.intentId, d.intentId);
  const edited = await x.tap(d, { action: 'edit', rev: d.rev, text: 'Tomorrow.' });
  assert.equal(edited.intentId, d.intentId);
  const first = await x.draft(args());
  assert.notEqual(first.intentId, d.intentId);
  const other = x.channel.thread('mail', 'personal', { conversation: 'c1', people: [], messages });
  const p = await x.draft(args({ thread: other, subject: undefined }), { space: 'personal' });
  assert.notEqual(p.intentId, d.intentId);
});
