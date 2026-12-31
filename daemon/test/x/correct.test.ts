import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard } from '@xinu/proto';
import { turnOn } from '../support/choice.ts';
import { calls } from '../support/x-daemon.ts';
import { type XDesk, postings, refused, standing, xDesk } from '../support/x-desk.ts';

const MINUTE = 60_000;
const [OLD, NEW] = ['The garden is open on Sunday.', 'The garden is open on Saturday.'];
const looksAt = (x: XDesk, id: string): number =>
  x.x.requests.filter((r) => r.method === 'GET' && r.path.startsWith(`/2/tweets/${id}`)).length;

test('x.edit_own: the card shows both texts, one yes corrects the post, and X keeps one post of it', async (t) => {
  const x = await xDesk(t);
  await x.post(OLD);
  const [post] = x.x.standing(x.me);
  const s = await x.draft(NEW, { corrects: post?.id ?? '' });
  assert.deepEqual([s.x?.was?.text, s.x?.was?.postId], [OLD, post?.id]);
  const booked = x.booked().length;
  await x.tap(s, NEW);
  await x.out();
  assert.equal(x.card(s).state, 'sent');
  const [now, ...more] = x.x.standing(x.me);
  assert.deepEqual([now?.text, more, now?.history], [NEW, [], [post?.id, now?.id]]);
  // What was read for the card is not paid for again.
  assert.deepEqual(
    x
      .booked()
      .slice(booked)
      .map((b) => b.units),
    [{ x_post_create: 1 }],
  );
  // The next one is for the post as it stands since, by whatever id it is called.
  const next = await x.draft('The garden is open on Friday.', { corrects: post?.id ?? '' });
  assert.deepEqual([next.x?.was?.text, next.x?.was?.postId], [NEW, now?.id]);
});

test('x.edit_own: past the time that X says, and after the fifth correction, it says so, and nothing is deleted or posted instead', async (t) => {
  const x = await xDesk(t);
  const late = x.x.add({ by: x.me, text: OLD, at: Date.now() - 31 * MINUTE });
  const often = x.x.add({ by: x.me, text: 'Version 0' });
  let last = often;
  for (let n = 1; n <= 5; n += 1) last = x.x.edit(last.id, `Version ${n}`);
  for (const [id, words] of [
    [late.id, /X does not let this post be corrected|is over/],
    [last.id, /X does not let this post be corrected|as often as X lets it be/],
  ] as const) {
    await assert.rejects(x.draft(NEW, { corrects: id }), words);
    await assert.rejects(x.draft(NEW, { corrects: id }), /take it back and post it anew/);
  }
  assert.deepEqual([x.x.writes(), standing(x)], [[], [OLD, 'Version 5']]);

  // The time can end while the draft lies there.
  const post = x.x.add({ by: x.me, text: 'Just now.' });
  const s = await x.draft(NEW, { corrects: post.id });
  x.d.later(31 * MINUTE);
  await refused(x.prepare(s, NEW), 'unsupported');
  assert.deepEqual(x.x.writes(), []);
});

test('x.edit_own: only a post of this account is corrected', async (t) => {
  const x = await xDesk(t);
  const theirs = x.x.add({ by: x.other, text: 'Not yours.' });
  await assert.rejects(x.draft(NEW, { corrects: theirs.id }), /only a post of this account can be corrected/);
  assert.deepEqual(x.x.writes(), []);
});

test('x.edit_stale: changed on another device after the card or after the yes: it was read again and paid for, and nothing is written', async (t) => {
  for (const when of ['between the card and the yes', 'between the yes and the request'] as const)
    await t.test(when, async (t) => {
      const x = await xDesk(t);
      const post = x.x.add({ by: x.me, text: OLD });
      const s = await x.draft(NEW, { corrects: post.id });
      const change = (): void => void x.x.edit(post.id, 'By hand, on the phone.');
      if (when === 'between the card and the yes') {
        change();
        // What was read for the card is too old by now.
        x.d.later(6 * MINUTE);
      }
      const [looked, booked] = [looksAt(x, post.id), x.booked().length];
      const p = await x.tap(s, NEW).catch(() => null);
      if (when === 'between the yes and the request') {
        assert.ok(p !== null);
        change();
        x.d.later(6 * MINUTE);
      }
      await x.out();
      assert.ok(looksAt(x, post.id) > looked, 'it was not read again');
      const reads = x.booked().slice(booked);
      assert.ok(reads.length > 0 && reads.every((b) => b.units['x_read'] === 1), JSON.stringify(reads));
      assert.deepEqual(x.x.writes(), []);
      assert.deepEqual(standing(x), ['By hand, on the phone.']);
      assert.equal(x.card(s).state, 'open');

      // A new draft is for the version that stands, and goes.
      const next = await x.draft(NEW, { corrects: post.id });
      assert.equal(next.x?.was?.text, 'By hand, on the phone.');
      await x.tap(next, NEW);
      await x.out();
      assert.deepEqual(standing(x), [NEW]);
    });
});

/** The bot is asked to take it back. Gives how its run rests, and what the model read. */
const takesBack = (x: XDesk, postId: string) =>
  x.talk([calls('delete_own', { postId })], 'Take that post back.');
const openCard = (x: XDesk): ApprovalCard & { text: string } =>
  JSON.parse(
    String(x.d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'")[0]?.['body']),
  ) as ApprovalCard & { text: string };

test('x.delete_own: any post of the owner is deleted after one yes, an old one and one by hand too, and nobody else’s', async (t) => {
  const x = await xDesk(t);
  const deletes = (): number => x.x.writes().filter((r) => r.method === 'DELETE').length;
  const deletesIt = async (postId: string, ...shows: string[]): Promise<string> => {
    const asked = await takesBack(x, postId);
    assert.equal(asked.state, 'needs_owner', asked.heard);
    const card = JSON.stringify(openCard(x));
    for (const words of [...shows, 'Others may have seen it']) assert.ok(card.includes(words), words);
    const before = deletes();
    assert.equal(await x.d.settled(await x.d.approve(), 'needs_owner'), 'succeeded');
    assert.equal(deletes(), before + 1);
    return card;
  };
  await x.post(OLD);
  const [post] = x.x.standing(x.me);
  const byHand = x.x.add({ by: x.me, text: 'By hand.' });
  x.d.later(180 * MINUTE);
  const id = post?.id ?? '';
  const booked = x.booked().length;
  await deletesIt(id, OLD, 'up to 1 cent');
  assert.deepEqual(standing(x), ['By hand.']);
  // It is read once for the card, and both are paid for.
  assert.deepEqual(
    x
      .booked()
      .slice(booked)
      .map((b) => b.units),
    [{ x_read: 1 }, { x_delete: 1 }],
  );
  assert.ok((x.booked().at(-1)?.micro ?? 0) <= 10_000);
  assert.match((await takesBack(x, id)).heard, /was taken back already/);

  // Full access leaves that question as it is. The card has the words that stand there by now, and no price again.
  await turnOn(x.d);
  x.x.edit(byHand.id, 'By hand, and better.');
  assert.doesNotMatch(await deletesIt(byHand.id, 'By hand, and better.'), /up to 1 cent/);
  assert.deepEqual(standing(x), []);

  const theirs = x.x.add({ by: x.other, text: 'Not yours.', names: [x.me.id] });
  assert.match((await takesBack(x, theirs.id)).heard, /Somebody else wrote this post/);
  assert.match((await takesBack(x, '4242')).heard, /post is not available on X/);
  assert.deepEqual([deletes(), postings(x.x)], [2, 1]);
});

for (const when of ['before signing', 'after signing'] as const)
  test(`x.reply: a question edited a while ${when} needs another look and a new yes`, async (t) => {
    const x = await xDesk(t);
    const question = x.x.add({ by: x.other, text: 'Is there cake?', names: [x.me.id] });
    const s = await x.draft('Yes, always.', { answers: question.id });
    if (when === 'after signing') await x.tap(s);
    const looked = looksAt(x, question.id);
    const changed = x.x.edit(question.id, 'Is there lemonade?');
    x.d.later(6 * MINUTE);
    if (when !== 'after signing') await refused(x.prepare(s), 'conflict');
    await x.out();
    assert.equal(postings(x.x), 0);
    assert.ok(looksAt(x, question.id) > looked);
    const next = x.card(s);
    assert.equal(next.state, 'open');
    assert.ok(next.rev > s.rev);
    assert.deepEqual([next.x?.answers?.postId, next.x?.answers?.text], [changed.id, changed.text]);
    await x.tap(next);
    await x.out();
    assert.equal(x.x.standing(x.me)[0]?.answers, changed.id);
  });

test('x.reply: the question that was read for the draft is not paid for again by the yes and the send', async (t) => {
  const x = await xDesk(t);
  const question = x.x.add({ by: x.other, text: 'Is there cake?', names: [x.me.id] });
  const s = await x.draft('Yes, always.', { answers: question.id });
  const [looked, booked] = [looksAt(x, question.id), x.booked().length];
  assert.equal(looked, 1);
  await x.tap(s);
  await x.out();
  assert.equal(x.x.standing(x.me)[0]?.answers, question.id);
  assert.equal(looksAt(x, question.id), looked);
  const since = x.booked().slice(booked);
  assert.deepEqual(
    since.map((b) => b.units),
    [{ x_reply_called: 1 }],
  );
});

test('x.reply: a stale question needs review even if its target is current', async (t) => {
  const x = await xDesk(t);
  const question = x.x.add({ by: x.other, text: 'Is there cake?', names: [x.me.id] });
  const s = await x.draft('Yes, always.', { answers: question.id });
  // Another read can advance the shared target while the bot is writing from the earlier excerpt.
  const changed = x.x.edit(question.id, 'Is there lemonade?');
  const drafts = x.d.host.port('drafts');
  x.d.store.tx((tx) => {
    const d = drafts.read(tx, s.draftId);
    const target = JSON.parse(JSON.stringify(d.target)) as { replyTo: { postId: string } };
    target.replyTo.postId = changed.id;
    drafts.save(tx, { ...d, target });
  });
  const stale = x.card(s);
  x.d.later(6 * MINUTE);
  assert.equal(stale.x?.answers?.text, question.text);
  await refused(x.prepare(stale), 'conflict');
  const next = x.card(s);
  assert.ok(next.rev > stale.rev);
  assert.equal(next.x?.answers?.text, changed.text);
  assert.equal(postings(x.x), 0);
});
