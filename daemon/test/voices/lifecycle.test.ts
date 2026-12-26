import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEEPS_FOR } from '../../src/voices/drafts.ts';
import { XinuError } from '../../src/errors.ts';
import { codeIs } from '../support/temp-store.ts';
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
const cardState = (x: VoicesTest, id: string): string => x.card(id).state;

test('drafts.lifecycle: discarded, expired after a week, and opened again under the same intent', async (t) => {
  const x = await begin(t);
  const gone = await x.draft(args());
  const d = await x.tap(gone, { action: 'discard', rev: 1 });
  assert.deepEqual([d.state, cardState(x, d.id)], ['discarded', 'resolved']);
  await assert.rejects(x.tap(d, { action: 'edit', rev: 2, text: 'No.' }), codeIs('conflict'));

  const kept = await x.draft(args());
  await x.away(KEEPS_FOR - 60 * 60_000);
  assert.equal(x.port('drafts').get(kept.id).state, 'open');
  await x.away(80 * 60_000);
  const old = x.port('drafts').get(kept.id);
  assert.deepEqual([old.state, cardState(x, old.id)], ['expired', 'expired']);
  await assert.rejects(x.tap(old, { action: 'edit', rev: old.rev, text: 'No.' }), codeIs('conflict'));
  // Meanwhile the owner has said that she is somebody else.
  x.tx((tx) => tx.prepare("UPDATE entities SET audience = 'investor'").run());
  x.writes('The plan comes tomorrow, and I will send it to you as soon as it is here.');
  const back = await x.tap(old, { action: 'reopen' });
  assert.deepEqual([back.state, back.intentId, back.voice], ['open', kept.intentId, 'work-investor']);
  assert.notEqual(back.cardId, kept.cardId);
  assert.match(x.card(back).body.text, /^Hi Ann,\n\nThe plan comes tomorrow/);
  assert.equal(cardState(x, back.id), 'open');
});

test('drafts.lifecycle: what is on its way or has gone is not changed any more', async (t) => {
  const x = await begin(t);
  for (const state of ['sending', 'sent', 'handed_off']) {
    const d = await x.draft(args());
    x.tx((tx) => tx.prepare('UPDATE drafts SET state = ? WHERE id = ?').run([state, d.id]));
    for (const answer of [
      { action: 'edit', rev: 1, text: 'No.' },
      { action: 'discard', rev: 1 },
      { action: 'signature', rev: 1, on: false },
      { action: 'audience', scope: 'thread', audience: 'investor' },
    ])
      await assert.rejects(x.tap(d, answer), codeIs('conflict'), `${state} ${answer.action}`);
    assert.equal(x.card(d).body.text, TEXT);
  }
});

test('drafts.lifecycle: two devices change one draft, and the second learns what stands there', async (t) => {
  const x = await begin(t);
  const d = await x.draft(args());
  const mine = { action: 'edit', rev: 1, text: 'Plan tomorrow.' };
  const e = await x.tap(d, mine);
  const isTold = (err: unknown): boolean => {
    assert.ok(err instanceof XinuError);
    assert.equal(err.code, 'conflict');
    assert.deepEqual([err.details?.['rev'], err.details?.['text']], [2, 'Plan tomorrow.']);
    return true;
  };
  await assert.rejects(x.tap(d, { action: 'edit', rev: 1, text: 'Another one.' }), isTold);
  await assert.rejects(x.tap(d, { action: 'discard', rev: 1 }), isTold);
  assert.deepEqual([x.card(e).body.text, x.card(e).body.rev], ['Plan tomorrow.', 2]);
  const off = await x.tap(e, { action: 'signature', rev: 2, on: false });
  assert.deepEqual([off.withSignature, off.rev], [false, 3]);
});
