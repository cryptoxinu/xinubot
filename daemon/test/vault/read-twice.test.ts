import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readRun } from '../../src/engine/rows.ts';
import { wantsSecret } from '../../src/gateway/gave-up.ts';
import { unread } from '../../src/runtime/input.ts';
import { FakeReader } from '../support/fake-reader.ts';
import { until } from '../support/model-lab.ts';
import { type VaultLab, vaultLab } from '../support/vault-lab.ts';

/** "Marigold" may be the password for Hulu, and the order beside it is clear. */
const ORDER = 'my hulu one is marigold. book the table for two at Rosso tonight';

/** The message is stored while the reader still thinks, and a run has read it: it is in `state`, and said `last`. */
async function ran(x: VaultLab, reader: FakeReader, state: string, last: string, text = ORDER) {
  const thread = x.g.thread();
  const answer = reader.waits();
  const n = reader.asked.length;
  const sent = x.say(thread, text);
  await until('the reader is asked', () => reader.asked.length > n);
  await x.g.clock.advance(2_000);
  const { messageId, runId } = await sent;
  x.g.host.store.tx((t) => {
    t.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([runId, messageId]);
    t.prepare('UPDATE runs SET state = ? WHERE id = ?').run([state, runId]);
    t.putMessage({
      ...{ threadId: thread, role: 'bot', source: 'bot', origin: 'agent', runId },
      blocks: [{ type: 'text', text: last }],
    });
  });
  return { thread, messageId, runId, answer };
}
const runsOf = (x: VaultLab, thread: string) =>
  x.g.rows('SELECT id, state FROM runs WHERE thread_id = ? ORDER BY rowid', thread);
/** All that a run in this thread is given to read next. */
const given = (x: VaultLab, runId: string): string =>
  x.g.host.store.readTx((r) =>
    unread(r, readRun(r, runId), undefined)
      .flatMap((u) => u.parts)
      .map((p) => (p.block.type === 'text' ? p.block.text : ''))
      .join('\n'),
  );

const CANNOT = 'I booked Rosso for two. I can’t sign in to Hulu: that word is held back.';
const DONE = 'I booked Rosso for two tonight.';

test('read twice: a message whose words came back says that no step of it is done a second time', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const m = await ran(x, reader, 'succeeded', DONE);
  m.answer('NONE');
  await until('it is put right', () => x.text(m.messageId) === ORDER);
  const [, next] = runsOf(x, m.thread);
  assert.equal(next?.['state'], 'queued');
  const said = given(x, String(next?.['id']));
  assert.match(said, /book the table for two/);
  assert.match(said, /given the message above once before.* no step of it a second time/);
});

test('read twice: the same when the owner puts the words back, and not for one that no run has read yet', async (t) => {
  const reader = new FakeReader(() => null);
  const x = await vaultLab(t, { reader });
  const putBack = async (messageId: string): Promise<void> => {
    const item = x.items().findLast((i) => i.title === 'Held back');
    await x.phone.change('POST', `/vault/items/${item?.id ?? ''}/put-back`, { messageId });
    assert.equal(x.text(messageId), ORDER);
  };
  const m = await ran(x, reader, 'succeeded', DONE);
  m.answer(null);
  await putBack(m.messageId);
  assert.match(given(x, String(runsOf(x, m.thread)[1]?.['id'])), /no step of it a second time/);

  reader.answer = () => null;
  const fresh = await x.say(x.g.thread(), ORDER);
  await putBack(fresh.messageId);
  assert.doesNotMatch(given(x, fresh.runId), /second time/);
});

test('read twice: a run that gave up for want of what was held goes on when the reader has named it', async (t) => {
  for (const [state, last, isTold] of [
    ['succeeded', CANNOT, true],
    ['failed', 'What is the password for Hulu?', true],
    ['needs_owner', 'I need your Hulu password to go on.', true],
    ['running', 'One moment.', true],
    // It had all that it wanted, or the owner has ended it.
    ['succeeded', DONE, false],
    ['cancelled', CANNOT, false],
    ['outcome_unknown', CANNOT, false],
  ] as const) {
    const reader = new FakeReader();
    const x = await vaultLab(t, { reader });
    const m = await ran(x, reader, state, last);
    const isOver = ['succeeded', 'failed'].includes(state);
    m.answer('marigold');
    await until('it is put right', () => x.text(m.messageId).includes('[vault: Hulu]'));
    const runs = runsOf(x, m.thread);
    assert.equal(runs.length, isTold && isOver ? 2 : 1, `${state}: ${last}`);
    const said = given(x, String(runs.at(-1)?.['id']));
    if (!isTold) assert.equal(said, '', `${state}: ${last}`);
    else assert.match(said, /under their own name now.* no step of it a second time/, state);
    assert.ok(!x.database().includes('marigold'));
  }
});

test('read twice: when the talk has gone on since, nothing begins by itself', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const m = await ran(x, reader, 'succeeded', CANNOT);
  reader.answer = () => 'NONE';
  const next = await x.say(m.thread, 'and what is for lunch then?');
  m.answer('marigold');
  await until('it is put right', () => x.text(m.messageId).includes('[vault: Hulu]'));
  assert.deepEqual(
    runsOf(x, m.thread).map((r) => r['id']),
    [m.runId, next.runId],
  );
  assert.doesNotMatch(given(x, next.runId), /second time/);
});

test('read twice: whether somebody waits for a secret is read from what they said last', () => {
  for (const said of [
    'That word is held back, so I stopped there.',
    'I need the password for Hulu.',
    'I can’t open the gate without the code.',
    'Done with the table. What is the PIN?',
  ])
    assert.ok(wantsSecret(said), said);
  for (const said of [
    'Your Hulu password is saved. Need anything else?',
    'I signed in with the password and checked the bill.',
    'What time do you need the taxi?',
  ])
    assert.ok(!wantsSecret(said), said);
});
