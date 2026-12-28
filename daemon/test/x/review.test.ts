import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { AccountsAnswer, JsonObject, XLookedAnswer } from '@xinu/proto';
import { putNotice } from '../../src/engine/health.ts';
import { openOf } from '../../src/store/index.ts';
import { alex, sam } from '../support/fake-auth/profiles.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { resumeUnread } from '../support/used-daemon.ts';
import { X_CLIENT, type XDaemon, calls, signInX, xDaemon } from '../support/x-daemon.ts';
import { isPosting, postings, refused, xDesk } from '../support/x-desk.ts';
import { Website } from '../support/x-website.ts';

const TEXT = 'The garden opens at noon.';

async function restore({ d }: XDaemon): Promise<ScriptedDevice> {
  d.store.bumpEpoch('restore', 2);
  await d.phone.snapshot();
  d.signIn();
  await resumeUnread(d.phone);
  const tablet = d.device('phone');
  await tablet.pair(d.host.port('pairing').begin().qr);
  return tablet;
}

function review(device: ScriptedDevice, account: string, body: JsonObject = {}): Promise<XLookedAnswer> {
  return device.change('POST', `/accounts/${account}/x-looked`, body) as unknown as Promise<XLookedAnswer>;
}

function confirm(page: XLookedAnswer, drafts: { draftId: string; rev: number }[] = []): JsonObject {
  const there = drafts.map((one) => one.draftId);
  const revs = drafts.map((one) => one.rev);
  const { epoch, reviewId } = page;
  assert.ok(reviewId);
  return { clientOpId: randomUUID(), right: { epoch, reviewId, there, revs } };
}

for (const state of ['approved', 'unconfirmed'] as const)
  test(`x.review: an old selection cannot settle a newly ${state} series`, async (t) => {
    const x = await xDesk(t);
    const series = await x.draft([TEXT, 'Bring a picnic.'].join('\n\n---\n\n'));
    const tablet = await restore(x);
    const old = await review(tablet, x.account);
    assert.equal(old.drafts[0]?.rev, series.rev);
    const { phone } = x.d;
    const right = confirm(await review(phone, x.account));
    assert.equal((await review(phone, x.account, right)).looked, true);
    const { actionId } = await x.tap(x.card(series));
    if (state === 'unconfirmed') {
      x.x.troubles.push({ on: isPosting, does: 'lost' });
      await x.out();
    }
    assert.equal(x.stateOf(actionId), state);
    assert.equal(x.card(series).rev, series.rev);
    const requests = x.x.requests.length;
    await refused(review(tablet, x.account, confirm(old, [series])), 'conflict');
    await refused(review(phone, x.account, { ...right, clientOpId: randomUUID() }), 'conflict');
    assert.equal((await review(phone, x.account, right)).looked, true);
    assert.equal(x.stateOf(actionId), state);
    assert.equal(x.x.requests.length, requests);
    assert.equal(postings(x.x), state === 'approved' ? 0 : 1);
  });

test('x.review: interruption at the review commit leaves a replayable confirmation after restart', async (t) => {
  const x = await xDesk(t);
  const draft = await x.draft(TEXT);
  const tablet = await restore(x);
  const right = confirm(await review(tablet, x.account), [draft]);
  const { store } = x.d;
  const tx = store.tx.bind(store);
  // Lose the answer at the first commit that makes the review visible, before the route can write again.
  store.tx = (fn) => {
    const result = tx(fn);
    if (x.d.rows('SELECT who FROM x_looks').length > 0) {
      store.tx = tx;
      throw new Error('interrupted after commit');
    }
    return result;
  };
  await refused(review(tablet, x.account, right), 'tool_failed');
  assert.equal(x.card(draft).state, 'sent');
  const effects = () => ({
    reports: x.d.rows('SELECT id, state FROM handoffs WHERE draft_id = ?', draft.draftId),
    actions: x.d.rows('SELECT id, state FROM actions ORDER BY id'),
    requests: x.x.requests.length,
    charges: x.booked(),
  });
  const before = effects();
  assert.equal(before.reports.length, 1);
  const restarted = await x.process();
  assert.equal((await review(tablet, x.account, right)).looked, true);
  restarted.child.kill('SIGTERM');
  await restarted.ended;
  assert.deepEqual(effects(), before);
});

test('x.review: a failed confirmation write rolls back the review and the draft report', async (t) => {
  const x = await xDesk(t);
  const draft = await x.draft(TEXT);
  const tablet = await restore(x);
  const right = confirm(await review(tablet, x.account), [draft]);
  x.d.store.tx((tx) => {
    openOf(tx).db.exec(`CREATE TEMP TRIGGER stop_confirmation AFTER UPDATE OF status ON client_ops
      WHEN NEW.status = 'confirmed' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  });
  await refused(review(tablet, x.account, right), 'tool_failed');
  assert.deepEqual(x.d.rows('SELECT who FROM x_looks'), []);
  assert.deepEqual(x.d.rows('SELECT id FROM handoffs'), []);
  assert.deepEqual(x.d.rows('SELECT ref FROM x_holds'), []);
  assert.equal(x.card(draft).state, 'open');
  const restarted = await x.process();
  await refused(review(tablet, x.account, right), 'conflict');
  assert.equal((await review(tablet, x.account, { ...right, clientOpId: randomUUID() })).looked, true);
  restarted.child.kill('SIGTERM');
  await restarted.ended;
  assert.equal(x.card(draft).state, 'sent');
});

test('x.review: reopening a reviewed account on either device makes no paid request', async (t) => {
  const x = await xDesk(t);
  await x.draft(TEXT);
  x.x.add({ by: x.me, text: 'An older post.' });
  const tablet = await restore(x);
  const { phone } = x.d;
  const page = await review(phone, x.account);
  assert.equal(page.posts?.length, 1);
  assert.ok(x.booked().some((entry) => entry.micro > 0));
  await review(phone, x.account, confirm(page));
  const before = [x.x.requests.length, x.booked()];
  for (const device of [tablet, phone]) {
    const opened = await review(device, x.account);
    assert.equal(opened.looked, true);
    assert.deepEqual([x.x.requests.length, x.booked()], before);
    assert.equal(opened.posts, undefined);
  }
});

test('x.review: a lost conflict stays a conflict after the other device confirms', async (t) => {
  const x = await xDesk(t);
  const draft = await x.draft(TEXT);
  const tablet = await restore(x);
  const { phone } = x.d;
  const read = { clientOpId: randomUUID() };
  const stale = confirm(await review(tablet, x.account, read), [draft]);
  await phone.answer(draft.cardId, { action: 'edit', text: 'We open at two.', rev: draft.rev });
  await refused(review(tablet, x.account, stale), 'conflict');
  const current = confirm(await review(phone, x.account), [x.card(draft)]);
  assert.equal((await review(phone, x.account, current)).looked, true);
  const before = [x.x.requests.length, x.booked().length];
  await refused(review(tablet, x.account, stale), 'conflict');
  assert.equal((await review(phone, x.account, current)).looked, true);
  assert.equal((await review(tablet, x.account, read)).looked, true);
  await refused(review(tablet, x.account, { ...stale, ...read }), 'conflict');
  assert.deepEqual([x.x.requests.length, x.booked().length], before);
  assert.equal(x.card(draft).state, 'sent');
  assert.deepEqual(
    x.d
      .rows("SELECT response FROM client_ops WHERE route = 'POST /accounts/{id}/x-looked'")
      .map((r) => r['response']),
    [null, null, null, null],
  );
});

for (const already of [false, true])
  test(`x.review: first sign-in ${already ? 'after' : 'before'} confirming the unsigned page`, async (t) => {
    const x = await xDaemon(t);
    const { d } = x;
    const made = await d.phone.change('POST', '/accounts', { service: 'x', space: 'personal' });
    const id = (made as unknown as AccountsAnswer).accounts[0]?.id ?? assert.fail('no account');
    for (let n = 0; n < 20 && (await x.view(id)).next === 'guide'; n += 1) {
      await d.phone.change('POST', `/secrets/connector.${id}`, { entry: 'client_id', value: X_CLIENT });
      await d.phone.change('POST', `/accounts/${id}/reauth`, { mode: 'check' });
    }
    await x.talk([], 'Hello.');
    const tablet = await restore(x);
    const site = new Website(x);
    const unsigned = await review(tablet, id);
    assert.equal(unsigned.url, 'https://x.com');
    const old = confirm(unsigned);
    if (already) {
      assert.equal((await review(tablet, id, old)).looked, true);
      site.settle(site.press(TEXT), 'failed');
    }
    await signInX(d, x, sam, id);
    const notices = d.rows(
      "SELECT id FROM cards WHERE state = 'open' AND body ->> 'code' = 'x_must_look' AND body ->> '$.opens.values.account' = ?",
      id,
    );
    assert.equal(notices.length, 1);
    const page = await review(d.phone, id);
    assert.equal(page.looked, false);
    assert.notEqual(page.url, unsigned.url);
    assert.notEqual(page.reviewId, unsigned.reviewId);
    // Another open sheet on the same device cannot make the first page current again.
    await review(tablet, id);
    await refused(review(tablet, id, old), 'conflict');
    await refused(review(tablet, id, { ...old, clientOpId: randomUUID() }), 'conflict');
    assert.throws(() => site.press('Another post.'), { code: 'policy_blocked' });
    assert.equal((await review(d.phone, id, confirm(page))).looked, true);
    await refused(review(tablet, id, old), 'conflict');
    assert.doesNotThrow(() => site.press('Another post.'));
    assert.equal(postings(x.x), 0);
  });

test('x.review: empty reviews for two signed accounts cannot be exchanged', async (t) => {
  const x = await xDesk(t);
  const other = await x.connect(alex);
  const tablet = await restore(x);
  const page = await review(tablet, x.account);
  await refused(review(tablet, other, confirm(page)), 'conflict');
  const next = await review(tablet, other);
  assert.equal(next.looked, false);
  assert.equal((await review(tablet, other, confirm(next))).looked, true);
  assert.equal((await review(tablet, x.account)).looked, false);
});

test('x.review: matching replies identify the published reply before the owner marks one', async (t) => {
  const x = await xDesk(t);
  const first = x.x.add({ by: x.other, text: 'When on Friday?', names: [x.me.id] }, '12');
  const second = x.x.add({ by: x.other, text: 'When on Sunday?', names: [x.me.id] }, '13');
  const own = x.x.add({ by: x.me, text: 'The garden opens at one.' });
  const one = await x.draft(TEXT, { answers: first.id });
  const two = await x.draft(TEXT, { answers: second.id });
  const edit = await x.draft(TEXT, { corrects: own.id });
  const post = await x.draft(TEXT);
  assert.equal(one.rev, two.rev);
  const published = x.x.add({ by: x.me, text: TEXT, answers: second.id });
  const tablet = await restore(x);
  const before = x.x.requests.length;
  const page = await review(tablet, x.account);
  assert.equal(x.x.requests.length, before + 1);
  assert.equal(page.drafts.length, 4);
  const check = (draft: typeof one, destination: JsonObject) => {
    const row = page.drafts.find((d) => d.draftId === draft.draftId);
    assert.ok(row && Number.isFinite(row.at));
    assert.deepEqual(row, { draftId: draft.draftId, rev: draft.rev, text: TEXT, at: row.at, ...destination });
  };
  const author = x.other.handle;
  check(one, { replyTo: { postId: first.id, author } });
  check(two, { replyTo: { postId: second.id, author } });
  check(edit, { edits: own.id });
  check(post, { newPost: true });
  assert.deepEqual(
    page.posts?.find((p) => p.postId === published.id),
    {
      postId: published.id,
      text: TEXT,
      url: `https://x.com/${x.me.handle}/status/${published.id}`,
      at: published.at,
      replyToPostId: '13',
    },
  );
  assert.deepEqual([x.card(one).state, x.card(two).state], ['open', 'open']);
  const booked = x.booked();
  await review(tablet, x.account, confirm(page, [two]));
  assert.deepEqual(
    [one, two, edit, post].map((d) => x.card(d).state),
    ['open', 'sent', 'open', 'open'],
  );
  assert.equal(x.x.requests.length, before + 1);
  assert.deepEqual(x.booked(), booked);
  assert.equal(postings(x.x), 0);
});

test('x.review: a quote or malformed reply reference adds no destination to a recent post', async (t) => {
  const x = await xDesk(t);
  await x.draft(TEXT);
  x.x.add({ by: x.me, text: TEXT, quotes: '13' });
  x.x.add({ by: x.me, text: TEXT, answers: '13 extra' });
  const page = await review(await restore(x), x.account);
  assert.equal(page.posts?.length, 2);
  for (const post of page.posts ?? []) assert.ok(!('replyToPostId' in post));
});

test('x.review: repeating a confirmed operation with a different selection only reads present state', async (t) => {
  const x = await xDesk(t);
  const one = await x.draft(TEXT);
  const two = await x.draft('Bring boots.');
  const tablet = await restore(x);
  const page = await review(tablet, x.account);
  const accepted = confirm(page, [one]);
  const before = [x.x.requests.length, x.booked()];
  const answer = await review(tablet, x.account, accepted);
  assert.equal(answer.looked, true);
  const right = confirm(page, [two])['right'];
  assert.ok(right);
  assert.deepEqual(await review(tablet, x.account, { ...accepted, right }), answer);
  assert.deepEqual([x.card(one).state, x.card(two).state], ['sent', 'open']);
  assert.deepEqual([x.x.requests.length, x.booked()], before);
});

test('x.review: likes and follows keep their own hand-off controls', async (t) => {
  const x = await xDesk(t);
  const post = await x.draft(TEXT);
  const byHand = async (args: JsonObject, words: string) => {
    const { thread } = await x.talk([calls('hand_off', args)], words);
    const [row] = x.d.rows("SELECT id FROM cards WHERE kind = 'draft' AND thread_id = ?", thread);
    return x.card({ cardId: String(row?.['id']) });
  };
  const like = await byHand({ what: 'like', postId: '4242' }, 'Let me like 4242.');
  const follow = await byHand({ what: 'follow', handle: '@garden_club' }, 'Let me follow garden_club.');
  const opened = await x.open(like);
  const tablet = await restore(x);
  await refused(x.open(x.card(follow)), 'policy_blocked');
  const page = await review(tablet, x.account);
  assert.deepEqual(
    page.drafts.map((d) => d.draftId),
    [post.draftId],
  );
  for (const other of [like, follow]) {
    await refused(review(tablet, x.account, confirm(page, [post, x.card(other)])), 'conflict');
    assert.equal(x.card(post).state, 'open');
  }
  await review(tablet, x.account, confirm(page));
  assert.equal(x.card(like).state, 'handed_off');
  await x.d.phone.answer(like.cardId, { action: 'reported_sent', handoffId: opened.id });
  const second = await x.open(x.card(follow));
  await x.d.phone.answer(follow.cardId, { action: 'not_sent', handoffId: second.id });
  assert.deepEqual([x.card(like).state, x.card(follow).state], ['sent', 'open']);
  assert.deepEqual(x.d.rows('SELECT ref FROM x_holds'), []);
  assert.equal(postings(x.x), 0);
});

test('x.review: the first recorded notice survives a clock reversal', async (t) => {
  const x = await xDesk(t);
  await restore(x);
  await x.d.thread();
  const notices = () =>
    x.d.rows(
      "SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND body ->> 'code' = 'x_must_look' ORDER BY rowid",
    );
  const first = notices();
  assert.equal(first.length, 1);
  x.d.setClock(-60_000);
  x.d.store.tx((tx) => putNotice(tx, { code: 'x_must_look', text: 'Review X.' }));
  x.d.setClock(60_000);
  assert.equal(notices().length, 2);
  await x.d.thread();
  assert.deepEqual(notices(), first);
});

test('x.review: with no connected account the browser still has its own review', async (t) => {
  const x = await xDaemon(t);
  await x.talk([], 'Hello.');
  const tablet = await restore(x);
  const site = new Website(x);
  assert.throws(() => site.press(TEXT), { code: 'policy_blocked' });
  const notice = () =>
    x.d.rows("SELECT id FROM cards WHERE state = 'open' AND body ->> 'code' = 'x_must_look_browser'")[0];
  await until('the browser review', () => notice() !== undefined);
  await tablet.answer(String(notice()?.['id']), { action: 'other' });
  assert.doesNotThrow(() => site.press(TEXT));
  assert.equal(x.x.requests.length, 0);
});

test('x.review: a like alone does not pay for a post lookup', async (t) => {
  const x = await xDesk(t);
  await x.talk([calls('hand_off', { what: 'like', postId: '4242' })], 'Let me like 4242.');
  assert.equal(x.cards().length, 1);
  const tablet = await restore(x);
  const before = [x.x.requests.length, x.booked().length];
  const page = await review(tablet, x.account);
  assert.deepEqual([x.x.requests.length, x.booked().length], before);
  assert.deepEqual(page.drafts, []);
});
