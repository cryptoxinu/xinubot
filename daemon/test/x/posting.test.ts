import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AccountsAnswer, JsonObject } from '@xinu/proto';
import { askedOnceRead } from '../support/mail-daemon.ts';
import { turnOn } from '../support/choice.ts';
import { NOT_CALLED, NO_CREDIT, problem } from '../support/fake-x/index.ts';
import { type XDesk, isPosting, postings, refused, sign, standing, xDesk } from '../support/x-desk.ts';

const decisionOf = (x: XDesk, actionId: string): { answer: string; rules: { ruleId: string }[] } =>
  JSON.parse(String(x.d.rows('SELECT decision FROM actions WHERE id = ?', actionId)[0]?.['decision'])) as {
    answer: string;
    rules: { ruleId: string }[];
  };

test('x.post_once: one tap and it stands on X once, word for word, for its price; the same text again asks by its date', async (t) => {
  const x = await xDesk(t);
  const text = 'The garden is open on Sunday.';
  const s = await x.draft(text);
  assert.equal(postings(x.x), 0, 'a draft asked something of X');
  assert.equal(s.x?.handle, `@${x.me.handle}`);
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

test('x.public: a post and an answer ask although messages to known people go unshown; only the choice for the public changes that', async (t) => {
  const x = await xDesk(t);
  // No list of this build turns on any sending yet. Here it does, so that what the owner chose for each kind counts.
  const list = x.d.host.port('accessManifest');
  const covers = list.covers.bind(list);
  list.covers = (digest, tool, op, reach) =>
    (tool === 'draft_message' && op === 'send') || covers(digest, tool, op, reach);
  await turnOn(x.d);
  const setKind = async (kind: string): Promise<void> => {
    const items = [{ kind: 'thing_setting', key: `send.${kind}`, value: 'send' }];
    const { pendingId = '', diffDigest = '', policyVersion = 0 } = await askedOnceRead(x.d.phone, items);
    const authority = x.d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
    await x.d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
  };
  const question = x.x.add({ by: x.other, text: `@${x.me.handle} is there cake?`, names: [x.me.id] });
  const judged = async (text: string, { answers, learnt }: { answers?: string; learnt?: true } = {}) => {
    const s = await x.draft(text, answers === undefined ? {} : { answers });
    // As if its voice had learnt from five texts of the owner.
    if (learnt === true)
      x.d.store.tx((tx) =>
        tx
          .prepare("UPDATE drafts SET context = json_set(context, '$.accepted', 5) WHERE id = ?")
          .run([s.draftId]),
      );
    const { answer, rules } = decisionOf(x, (await x.prepare(s, text)).actionId);
    return { answer, rules: rules.map((r) => r.ruleId) };
  };
  // A post names nobody whom the owner could have written to, so the floor asks too, until they choose for the public.
  const shown = { answer: 'ask', rules: ['floor.first_contact', 'full_access.show.kind.public'] };
  assert.deepEqual(await judged('A first word.'), shown);
  for (const kind of ['known', 'wrote_first', 'new', 'group', 'site']) await setKind(kind);
  assert.deepEqual(await judged('A second word.', { learnt: true }), shown);
  // An answer was written with somebody else's words in view, and that asks by itself.
  const under = { ...shown, rules: [...shown.rules, 'tight.untrusted', 'tight.disclosure'] };
  assert.deepEqual(await judged('There is cake.', { answers: question.id }), under);
  await setKind('public');
  // Until then a draft in any voice is shown first (R-119), and with it the choice for the public counts.
  assert.deepEqual((await judged('A third word.')).rules, ['floor.first_contact', 'full_access.show.draft']);
  const goes = { answer: 'allow', rules: ['full_access.send.public'] };
  assert.deepEqual(await judged('A fourth word.', { learnt: true }), goes);
  assert.equal(postings(x.x), 0);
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
