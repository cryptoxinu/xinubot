import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { AccountsAnswer, JsonObject, XLookedAnswer } from '@xinu/proto';
import { putNotice } from '../../src/engine/health.ts';
import { sam } from '../support/fake-auth/profiles.ts';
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
  return { clientOpId: randomUUID(), right: { epoch: page.epoch, there, revs } };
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
    x.d.rows("SELECT response FROM client_ops WHERE route = 'POST /accounts/{id}/x-looked'").map((r) => r['response']),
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
    const page = await review(d.phone, id);
    assert.equal(page.looked, false);
    assert.notEqual(page.url, unsigned.url);
    await refused(review(tablet, id, old), 'conflict');
    assert.throws(() => site.press('Another post.'), { code: 'policy_blocked' });
    assert.equal((await review(d.phone, id, confirm(page))).looked, true);
    assert.doesNotThrow(() => site.press('Another post.'));
    assert.equal(postings(x.x), 0);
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
  const page = await review(tablet, x.account);
  assert.deepEqual(page.drafts.map((d) => d.draftId), [post.draftId]);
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
    x.d.rows("SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND body ->> 'code' = 'x_must_look' ORDER BY rowid");
  const first = notices();
  assert.equal(first.length, 1);
  x.d.setClock(-60_000);
  x.d.store.tx((tx) => putNotice(tx, { code: 'x_must_look', text: 'Review X.' }));
  x.d.setClock(60_000);
  assert.equal(notices().length, 2);
  await x.d.thread();
  assert.deepEqual(notices(), first);
});
