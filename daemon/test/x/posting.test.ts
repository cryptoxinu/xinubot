import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AccountsAnswer, JsonObject } from '@xinu/proto';
import { KEEPS_FOR, type StoredDrafts } from '../../src/voices/drafts.ts';
import { NOT_CALLED, NO_CREDIT, problem } from '../support/fake-x/index.ts';
import { textOf } from '../support/loop-lab.ts';
import { putFact } from '../support/put-bot.ts';
import { type Shown, isPosting, postings, refused, sign, standing, xDesk } from '../support/x-desk.ts';

test('x.post_once: one tap and it stands on X once, word for word, for its price; the same text again asks by its date', async (t) => {
  const x = await xDesk(t);
  const text = 'The garden is open on Sunday.';
  const s = await x.draft(text);
  assert.equal(postings(x.x), 0, 'a draft asked something of X');
  assert.equal(s.x?.handle, `@${x.me.handle}`);
  // Whoever writes it knows that everybody reads it, and how several are kept apart.
  const asked = x.d.script.seen.map(textOf).findLast((said) => /^BRIEF /m.test(said)) ?? '';
  assert.match(asked, /^TO everybody, in public$/m);
  assert.match(asked, /^POSTS one, or as many as the brief asks for, with a line --- between two$/m);
  const p = await x.tap(s, text);
  assert.equal(p.series, undefined);
  assert.equal(postings(x.x), 0, 'there is still time to undo it');
  await x.out();
  const [post] = x.x.standing(x.me);
  assert.deepEqual([standing(x), postings(x.x), post?.madeWithAi], [[text], 1, false]);
  const now = x.card(s);
  assert.deepEqual([now.state, now.cardState, now.x?.posts[0]?.state], ['sent', 'resolved', 'stands']);
  assert.equal(now.x?.posts[0]?.url, `https://x.com/${x.me.handle}/status/${post?.id ?? ''}`);
  assert.deepEqual(x.booked().at(-1), { units: { x_post_create: 1 }, micro: 15_000, estimated: false });

  // It stands for certain, so the ordinary rule holds: the card says when, and a yes that names it lets one go.
  const again = await x.draft(text);
  const q = await x.prepare(again, text);
  assert.deepEqual(
    q.earlier.map((e) => e.id),
    [p.actionId],
  );
  assert.deepEqual([q.floor, q.choices.includes('task')], [true, false]);
  await assert.rejects(sign(x.d, { ...q, earlier: [] }), /approval_mismatch/);
  await sign(x.d, q);
  await x.out();
  assert.deepEqual([standing(x), postings(x.x)], [[text, text], 2]);
});

test('x.key_ignored: X does nothing with the key of a request, and a lost answer still makes one request and one question', async (t) => {
  const x = await xDesk(t);
  x.x.troubles.push({ on: isPosting, does: 'lost' });
  const s = await x.draft('The answer to this is lost.');
  const { actionId } = await x.tap(s);
  await x.out();
  assert.equal(x.stateOf(actionId), 'unconfirmed');
  assert.ok(x.x.requests.find(isPosting)?.key !== undefined, 'the key goes along all the same');
  assert.deepEqual([standing(x), postings(x.x)], [[s.text], 1]);
  const now = x.card(s);
  assert.deepEqual([now.state, now.settles, now.x?.posts[0]?.state], ['sending', { actionId }, 'unknown']);
  // It counts in full, for X may bill it.
  assert.deepEqual(x.booked().at(-1), { units: { x_post_create: 1 }, micro: 15_000, estimated: true });
  await x.settle(actionId, 'confirmed');
  assert.deepEqual([x.card(s).state, x.stateOf(actionId), postings(x.x)], ['sent', 'confirmed', 1]);
});

test('x.called: X lets a program answer whoever named or quoted the owner, and once; for others the card offers X’s own page', async (t) => {
  const x = await xDesk(t);
  const own = x.x.add({ by: x.me, text: 'The garden is open on Sunday.' });
  const named = x.x.add({ by: x.other, text: 'Is there cake?', names: [x.me.id] });
  const quoted = x.x.add({ by: x.other, text: 'Look at this.', quotes: own.id });
  // It only looks like a mention: X lists nobody.
  const neither = x.x.add({ by: x.other, text: `A word about @${x.me.handle}`, names: [] });

  for (const [post, text] of [
    [named, 'There is.'],
    [quoted, 'Thank you for that.'],
  ] as const) {
    const s = await x.post(text, { answers: post.id });
    assert.deepEqual([s.state, s.x?.answers?.postId], ['sent', post.id], post.text);
    assert.equal(x.x.standing(x.me).at(-1)?.answers, post.id);
  }
  assert.deepEqual(x.booked().at(-1), { units: { x_reply_called: 1 }, micro: 10_000, estimated: false });
  // Under an own post it is a post as any other.
  await x.post('Bring boots.', { answers: own.id });
  assert.deepEqual(x.booked().at(-1), { units: { x_post_create: 1 }, micro: 15_000, estimated: false });

  const before = postings(x.x);
  for (const [post, text] of [
    [neither, 'A word to somebody who has not asked.'],
    [named, 'And lemonade.'],
  ] as const) {
    const s = await x.draft(text, { answers: post.id });
    await refused(x.prepare(s), 'unsupported');
    const now = x.card(s);
    assert.deepEqual([now.state, now.byHand, now.canSend], ['open', 'x', 'copy_only'], post.text);
  }
  assert.equal(postings(x.x), before);
  assert.equal(x.d.rows('SELECT id FROM handoffs').length, 0, 'offering is not opening');
});

test('x.called: only X’s clear no to an answer offers its own page; a pause, a failure and used-up credit do not', async (t) => {
  const x = await xDesk(t);
  const cases = [
    { does: { status: 403, body: NOT_CALLED }, says: /has not named or quoted you/, byHand: 'x' },
    { does: { status: 402, body: NO_CREDIT }, says: /credit at X is used up/, byHand: undefined },
    {
      does: { status: 429, body: problem(429, 'Too Many Requests', 'slow'), headers: { 'retry-after': '1' } },
      ...{ says: /for 1 seconds/, byHand: undefined },
    },
  ] as const;
  for (const [n, { does, says, byHand }] of cases.entries()) {
    const post = x.x.add({ by: x.other, text: `Question ${n}?`, names: [x.me.id] });
    x.x.troubles.push({ on: isPosting, does });
    const s = await x.draft(`Answer ${n}.`, { answers: post.id });
    const { actionId } = await x.tap(s);
    await x.out();
    const now = x.card(s);
    assert.equal(x.stateOf(actionId), 'failed');
    assert.deepEqual([now.state, now.byHand], ['open', byHand], String(says));
    assert.match(now.notSent ?? '', says);
    // Two seconds later X takes something again.
    x.d.later(2_000);
  }
  // A failure of X says nothing of whether the post stands.
  const post = x.x.add({ by: x.other, text: 'One more?', names: [x.me.id] });
  x.x.troubles.push({ on: isPosting, does: { status: 500 } });
  const s = await x.draft('One more answer.', { answers: post.id });
  const { actionId } = await x.tap(s);
  await x.out();
  assert.deepEqual([x.stateOf(actionId), x.card(s).byHand], ['unconfirmed', undefined]);
  assert.deepEqual(standing(x), []);
});

test('x.reserved: what a post costs is held before it goes, a link raises it, and without a price X is not asked', async (t) => {
  const x = await xDesk(t);
  const { d } = x;
  const price = (units: JsonObject): Promise<unknown> =>
    d.phone.change('POST', '/prices', { entry: { kind: 'price', provider: 'x', model: 'api', units } });
  const s = await x.post('Read this: garden.example.com/sunday');
  assert.deepEqual(x.booked().at(-1), {
    ...{ units: { x_post_create_link: 1 }, micro: 200_000, estimated: false },
  });
  assert.equal(s.state, 'sent');
  const dear = await x.draft('And this: https://garden.example.com/monday');
  assert.equal(dear.x?.priceMicro, 200_000, 'the card says it from ten cents on');

  // Half a year after the page was read nobody believes it any more; what the owner has entered counts.
  const none = await x.draft('Nobody knows what this costs.');
  d.later(181 * 24 * 60 * 60_000);
  const before = [x.x.requests.length, x.booked().length];
  const e = await refused(x.prepare(none), 'price_unknown');
  assert.match(e.message, /Nobody has said what X charges for a post, so X was not asked/);
  assert.deepEqual([x.x.requests.length, x.booked().length, x.card(none).state], [...before, 'open']);
  await price({ x_post_create: 20_000 });
  assert.equal((await x.prepare(x.card(none))).text, none.text);
  assert.deepEqual([x.x.requests.length, x.booked().length], before);
});

test('x.no_lecture: that X may suspend an account is said once, at the start, and never with a post', async (t) => {
  const x = await xDesk(t);
  const { services } = (await x.d.phone.call('GET', '/accounts')) as unknown as AccountsAnswer;
  const about = services.find((s) => s.id === 'x')?.note ?? '';
  assert.equal(about.match(/suspend/g)?.length, 1, about);
  const s = await x.post('A word about gardens.');
  const said = JSON.stringify([s, x.d.rows("SELECT body FROM cards WHERE kind <> 'draft'")]);
  assert.doesNotMatch(said, /suspend|terms of|allowed by X|automation rules/i);
});

test('x.wait: a second Send waits the full retry interval even from another draft', async (t) => {
  const x = await xDesk(t);
  x.x.troubles.push({ on: isPosting, does: { status: 429, headers: { 'retry-after': '90' } } });
  await x.post('First.');
  const next = await x.draft('Second.');
  await refused(x.prepare(next), 'provider_capacity');
  assert.equal(postings(x.x), 1);
  x.d.later(91_000);
  await x.tap(x.card(next));
  await x.out();
  assert.deepEqual(standing(x), ['Second.']);
});

test('x.cap: X’s monthly allowance and the owner’s spending limit have different remedies', async (t) => {
  const x = await xDesk(t);
  const body = problem(429, 'UsageCapExceeded', 'Monthly cap', 'https://api.x.com/2/problems/usage-capped');
  x.x.troubles.push({ on: isPosting, does: { status: 429, body } });
  const capped = await x.post('First.');
  assert.match(capped.notSent ?? '', /monthly/i);
  assert.doesNotMatch(capped.notSent ?? '', /spending limit/i);
  const limit = problem(403, 'Spending limit', 'Spending cap');
  x.x.troubles.push({ on: isPosting, does: { status: 403, body: limit } });
  assert.match((await x.post('Second.')).notSent ?? '', /spending limit/i);
});

test('x.links: the destination, length, reservation and final price agree beside punctuation and Japanese', async (t) => {
  const x = await xDesk(t);
  for (const [before, after, signs] of [
    ['More...', '/a', 30],
    ['見て', '/b', 27],
    ['Sunday -', '/c', 31],
    ['Now ', 'です', 31],
  ] as const) {
    const text = `${before}https://garden.org${after}`;
    const s = await x.draft(text);
    const [post] = s.x?.posts ?? [];
    const link = after.startsWith('/') ? `https://garden.org${after}` : 'https://garden.org';
    assert.deepEqual(post?.links, [{ text: link, host: 'garden.org' }], text);
    assert.deepEqual([post?.length, s.x?.priceMicro], [signs, 200_000]);
    await x.tap(s, text);
    await x.out();
    const [held] = x.d.rows(
      "SELECT amount_micro FROM reservations WHERE provider = 'x' ORDER BY rowid DESC LIMIT 1",
    );
    assert.deepEqual([held?.['amount_micro'], x.booked().at(-1)?.micro], [200_000, 200_000]);
  }
});

test('x.private: the card names a private source where something of it stands in the text, and nowhere else', async (t) => {
  const x = await xDesk(t);
  const line = 'This draws on what is private: your files. Everybody can read a post.';
  const [drafts, blobs] = [x.d.host.port('drafts'), x.d.host.port('blobs')];
  /** The chat of this draft has read a private file. */
  const read = (s: Shown, text: string): string[] => {
    const had = x.d.store.tx((tx) => {
      const d = drafts.read(tx, s.draftId);
      const labels = { ...drafts.labelsOf(tx, d), private: true, privateSources: ['files', x.account] };
      const result = { content: [{ type: 'text', text }], isError: false, origin: 'untrusted', labels };
      const call = { v: 1, callId: 'one', call: { name: 'files', operation: 'read', args: {} }, result };
      const about = { mediaType: 'application/json', origin: 'untrusted' as const, labels };
      const { sha256 } = blobs.putIn(tx, Buffer.from(JSON.stringify(call)), about);
      blobs.addRef(tx, sha256);
      tx.prepare(
        `INSERT INTO steps (id, run_id, n, kind, tool, operation, labels, status, result_blob, started_at, created_at)
         SELECT ?, run_id, max(n) + 1, 'tool', 'files', 'read', ?, 'done', ?, 0, 0 FROM steps WHERE run_id = ?`,
      ).run([`stp_${s.draftId.slice(4)}`, JSON.stringify(labels), sha256, d.runId]);
      return { d, labels };
    });
    // The card is drawn later, as a tool has ended before the bot writes.
    x.d.store.tx((tx) => drafts.save(tx, had.d, { labels: had.labels }));
    return x.card(s).x?.says ?? [];
  };
  const file = 'Notes for Robin. The side gate opens at ten, and the key is under the pot.';
  const s = await x.draft('Come by: the side gate opens at ten.');
  assert.deepEqual(read(s, file), [line]);
  const other = await x.draft('Roses like the sun.');
  assert.deepEqual(read(other, file), []);
  // What the owner has said themself they may say to everybody.
  const words = 'Post that the side gate opens at ten.';
  const said = await x.draft('The side gate opens at ten.', {}, words);
  assert.deepEqual(read(said, 'The side gate opens at ten.'), []);
  assert.equal(postings(x.x), 0);
});

test('x.private: what memory gave to the chat by itself is named too where it stands in the text', async (t) => {
  const x = await xDesk(t);
  const drafts = x.d.host.port('drafts');
  const line = 'This draws on what is private: what Xinu Bot remembers. Everybody can read a post.';
  const fact = {
    ...{
      id: `fct_${'k'.repeat(26)}`,
      scope: 'space:personal',
      space: 'personal',
      subject: 'owner',
      since: 0,
    },
    value: 'The spare key is under the blue pot.',
  };
  x.d.store.tx((tx) => {
    putFact(tx, fact);
  });
  /** The run of this draft began with this fact beside the question. */
  const recalled = (s: Shown): string[] => {
    x.d.store.tx((tx) => {
      const d = drafts.read(tx, s.draftId);
      const sources = ['memory:personal'];
      const labels = { ...drafts.labelsOf(tx, d), private: true, privateSources: sources };
      tx.prepare(
        `INSERT INTO recall_log (id, run_id, query, gated, items, tokens, origin, labels, created_at)
         VALUES (?, ?, '', 0, ?, 1, 'system', ?, 0)`,
      ).run([
        ...[`rcl_${s.draftId}`, d.runId, JSON.stringify([{ ref: fact.id, kind: 'fact', score: 1 }])],
        JSON.stringify(labels),
      ]);
      drafts.save(tx, d, { labels });
    });
    return x.card(s).x?.says ?? [];
  };
  assert.deepEqual(recalled(await x.draft('Come by, the spare key is under the blue pot.')), [line]);
  assert.deepEqual(recalled(await x.draft('Roses like the sun.')), []);
  const words = 'Post that the spare key is under the blue pot.';
  assert.deepEqual(recalled(await x.draft('The spare key is under the blue pot.', {}, words)), []);
});

for (const reason of ['copy_only', 'not_called'] as const)
  test(`x.fallback: editing a ${reason} reply keeps it by hand without a posting estimate`, async (t) => {
    const x = await xDesk(t);
    const names = reason === 'not_called' ? [x.me.id] : [];
    const question = x.x.add({ by: x.other, text: 'When?', names });
    const s = await x.draft('Friday.', { answers: question.id });
    if (reason === 'not_called') {
      x.x.troubles.push({ on: isPosting, does: { status: 403, body: NOT_CALLED } });
      await x.tap(s);
      await x.out();
    } else await refused(x.prepare(s), 'unsupported');
    const offered = x.card(s);
    assert.deepEqual([offered.canSend, offered.byHand], ['copy_only', 'x']);
    const before = postings(x.x);
    const text = 'See https://garden.org/a';
    await x.d.phone.answer(s.cardId, { action: 'edit', rev: offered.rev, text });
    const edited = x.card(s);
    // An older client can still ask to prepare the edited card.
    await refused(x.prepare(edited), 'unsupported');
    assert.deepEqual([edited.canSend, edited.byHand, edited.x?.priceMicro], ['copy_only', 'x', undefined]);
    const page = new URL((await x.open(edited)).url ?? '');
    assert.equal(page.searchParams.get('text'), text);
    assert.equal(page.searchParams.get('in_reply_to'), question.id);
    assert.equal(postings(x.x), before);
  });

test('x.fallback: reopening an expired not_called reply keeps the edited link by hand', async (t) => {
  const x = await xDesk(t);
  const question = x.x.add({ by: x.other, text: 'When?', names: [x.me.id] });
  const s = await x.draft('Friday.', { answers: question.id });
  x.x.troubles.push({ on: isPosting, does: { status: 403, body: NOT_CALLED } });
  await x.tap(s);
  await x.out();
  const text = 'See https://garden.org/a';
  await x.d.phone.answer(s.cardId, { action: 'edit', rev: x.card(s).rev, text });
  assert.equal(x.card(s).canSend, 'copy_only');
  x.d.later(KEEPS_FOR);
  const drafts = x.d.host.port('drafts') as unknown as StoredDrafts;
  x.d.store.tx((tx) => drafts.expire(tx));
  assert.equal(x.card(s).state, 'expired');
  await x.d.phone.answer(s.cardId, { action: 'reopen' });
  const back = x.cards().find((d) => d.draftId === s.draftId && d.cardId !== s.cardId);
  assert.ok(back);
  assert.deepEqual([back.canSend, back.byHand, back.x?.priceMicro], ['copy_only', 'x', undefined]);
  await refused(x.prepare(back), 'unsupported');
  // The week-old question is out of the cache. Finish a lookup before opening the reviewed card.
  await x.d.host.port('voices').look(back.draftId);
  const fresh = x.card(back);
  assert.deepEqual([fresh.canSend, fresh.byHand, fresh.x?.priceMicro], ['copy_only', 'x', undefined]);
  const page = new URL((await x.open(fresh)).url ?? '');
  assert.equal(page.searchParams.get('text'), text);
  assert.equal(page.searchParams.get('in_reply_to'), question.id);
  assert.equal(postings(x.x), 1);
});
