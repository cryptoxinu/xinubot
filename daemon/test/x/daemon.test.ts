import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Receipt } from '@xinu/proto';
import { type XDesk, onPhone, postings, settle, standing, xDesk } from '../support/x-desk.ts';
import { BOUND, KILLS, killsAt, quiet } from '../support/x-kills.ts';

const TEXT = 'The garden is open on Sunday.';
const ORDER = `Post this on X: ${TEXT}`;
interface Told {
  threadId?: string;
  type: string;
  payload: { actionId?: string; state?: string; receipt?: Receipt };
}
/** What the phone was told of this action, the oldest first. */
const toldOf = (x: XDesk, actionId: string): Told[] =>
  (x.d.phone.applied() as unknown as Told[]).filter(
    (e) => e.type === 'action.state' && e.payload.actionId === actionId,
  );

test('daemon.x: "Post this on X" from a phone puts up a card, one yes posts it once, and its receipt stands in the thread', async (t) => {
  const x = await xDesk(t);
  const s = await x.draft(TEXT, {}, ORDER);
  const thread = String(x.d.rows('SELECT thread_id FROM cards WHERE id = ?', s.cardId)[0]?.['thread_id']);
  const seen = await onPhone(x.d, s.cardId, 'the card', (c) => c.state === 'open');
  assert.deepEqual(
    [seen.text, seen.x?.handle, seen.canSend, postings(x.x)],
    // Nothing speaks against sending it.
    [TEXT, `@${x.me.handle}`, undefined, 0],
  );
  const { actionId } = await x.tap(seen);
  await x.out();
  const [post, ...more] = x.x.standing(x.me);
  assert.deepEqual([post?.text, more, postings(x.x)], [TEXT, [], 1]);

  const over = await onPhone(x.d, s.cardId, 'that it stands', (c) => c.state === 'sent');
  const url = `https://x.com/${x.me.handle}/status/${post?.id ?? ''}`;
  assert.deepEqual(
    [over.cardState, over.x?.posts.map((p) => [p.state, p.url])],
    ['resolved', [['stands', url]]],
  );
  const told = toldOf(x, actionId);
  const last = told.at(-1);
  assert.deepEqual([last?.threadId, last?.payload.state], [thread, 'confirmed']);
  assert.ok(JSON.stringify(last?.payload.receipt?.ref).includes(post?.id ?? 'no post'), JSON.stringify(last));
  assert.equal(told.filter((e) => e.payload.state === 'dispatched').length, 1, 'it left once');
});

test(
  'daemon.x: killed between the yes and the answer of X, it asks the owner, posts nothing more and ends with their word',
  BOUND,
  async (t) => {
    const x = await xDesk(t);
    const s = await x.draft(TEXT, {}, ORDER);
    await x.d.phone.snapshot();
    const lost = KILLS.find((k) => k.at === 'after') ?? assert.fail('there is no such kill');
    const { ended } = await killsAt(x, lost);
    const { actionId } = await x.tap(s);
    await ended;
    assert.deepEqual([standing(x), postings(x.x)], [[TEXT], 1]);
    x.x.before = () => Promise.resolve();

    await x.process();
    const asks = await onPhone(x.d, s.cardId, 'that nobody knows', (c) => c.settles !== undefined);
    assert.deepEqual(asks.settles, { actionId });
    await quiet(x, 1);
    await settle(x.d, actionId, 'confirmed');
    const over = await onPhone(x.d, s.cardId, 'that it is over', (c) => c.cardState === 'resolved');
    assert.equal(over.state, 'sent');
    await x.d.phone.sync();
    assert.equal(toldOf(x, actionId).at(-1)?.payload.state, 'confirmed');
    assert.deepEqual([standing(x), postings(x.x)], [[TEXT], 1]);
  },
);
