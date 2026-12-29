import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { DraftCard, JsonObject, XLookedAnswer } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { registerConnectGuard } from '../../src/connections/registry.ts';
import { mustBeLooked } from '../../src/connectors/x/looked.ts';
import { endDrafts } from '../../src/voices/restored.ts';
import { alex } from '../support/fake-auth/profiles.ts';
import { newMac } from '../support/new-mac.ts';
import { pairAgain, rested, resume, resumeUnread } from '../support/used-daemon.ts';
import { tempRoot } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { calls } from '../support/x-daemon.ts';
import { type XDesk, isPosting, postings, refused, standing, xDesk } from '../support/x-desk.ts';
import { Website } from '../support/x-website.ts';

const TEXT = 'The garden is open on Sunday.';
const looked = (x: Pick<XDesk, 'd' | 'account'>, right?: JsonObject): Promise<XLookedAnswer> =>
  x.d.phone.change('POST', `/accounts/${x.account}/x-looked`, {
    ...(right === undefined ? {} : { right }),
  }) as unknown as Promise<XLookedAnswer>;

test('x.restored: after a new beginning of the data nothing goes out on X by any way until the owner has said once that the newest posts are right', async (t) => {
  const x = await xDesk(t);
  const site = new Website(x);
  const own = x.x.add({ by: x.me, text: 'An older post.' });
  const [plain, correction] = [await x.draft(TEXT), await x.draft('A newer word.', { corrects: own.id })];
  const liked = await x.talk([calls('hand_off', { what: 'like', postId: '4242' })], 'Let me like 4242.');
  const [like] = x.d.rows("SELECT id FROM cards WHERE kind = 'draft' AND thread_id = ?", liked.thread);
  // As an update that was taken back leaves it: older data, and an epoch of its own.
  x.d.store.bumpEpoch('restore', 2, () => undefined);
  await x.d.phone.snapshot().catch(() => undefined);
  const unread = async (why: RegExp): Promise<void> => {
    const page = await looked(x);
    assert.deepEqual([page.looked, page.posts], [false, undefined]);
    assert.match(page.why ?? '', why);
    assert.match(page.why ?? '', /Open X and look at them there/);
  };
  await unread(/more than your limit leaves/);
  x.d.signIn();
  await unread(/Xinu Bot is paused/);
  // The limits are signed and it goes on again, so that nothing but the missing look holds a post back.
  await resumeUnread(x.d.phone);
  const writes = x.x.writes().length;
  for (const s of [plain, correction]) {
    const e = await refused(x.prepare(x.card(s)), 'policy_blocked');
    assert.match(e.message, /Review your recent posts on X/);
    assert.match(e.message, /Other pauses still apply/);
    assert.equal((e.answer.body['details'] as JsonObject | undefined)?.['why'], 'x_must_look');
  }
  await refused(x.open(x.card(plain)), 'policy_blocked');
  await refused(x.open(x.card({ cardId: String(like?.['id']) })), 'policy_blocked');
  assert.throws(() => site.press(TEXT), { code: 'policy_blocked' });
  assert.equal(x.x.writes().length, writes);
  assert.equal(x.d.rows('SELECT id FROM handoffs').length, 0);

  const seen = await looked(x);
  assert.ok(seen.reviewId);
  assert.deepEqual([seen.looked, seen.posts?.map((p) => p.text)], [false, ['An older post.']], seen.why);
  await refused(looked(x, { epoch: seen.epoch - 1, there: [] }), 'stale_epoch');
  assert.equal((await looked(x, { epoch: seen.epoch, reviewId: seen.reviewId, there: [] })).looked, true);
  await x.tap(x.card(plain), TEXT);
  await x.out();
  assert.deepEqual([standing(x), postings(x.x)], [['An older post.', TEXT], 1]);
  assert.doesNotThrow(() => site.press('Something else.'));
});

test('x.restored: an edit on another device invalidates the whole selection', async (t) => {
  const x = await xDesk(t);
  const [one, two] = [await x.draft(TEXT), await x.draft('Two gardens.')];
  x.d.store.bumpEpoch('restore', 2);
  await x.d.phone.snapshot().catch(() => undefined);
  x.d.signIn();
  await resumeUnread(x.d.phone);
  const tablet = x.d.device('phone');
  await tablet.pair(x.d.host.port('pairing').begin().qr);
  const seen = await looked(x);
  assert.ok(seen.reviewId);
  const there = [one.draftId, two.draftId];
  const revs = [one.rev, two.rev];
  await tablet.answer(two.cardId, { action: 'edit', rev: two.rev, text: 'Three gardens.' });
  assert.ok(x.card(two).rev > two.rev);
  await refused(looked(x, { epoch: seen.epoch, reviewId: seen.reviewId, there, revs }), 'conflict');
  assert.deepEqual(
    [x.card(one).state, x.card(two).state, x.card(two).text],
    ['open', 'open', 'Three gardens.'],
  );
  assert.deepEqual(x.d.rows('SELECT id FROM handoffs'), []);
  assert.deepEqual(x.d.rows('SELECT who FROM x_looks'), []);
  assert.deepEqual(
    there.map((id) => seen.drafts.find((d) => d.draftId === id)?.rev),
    revs,
  );
  const fresh = await looked(x);
  assert.ok(fresh.reviewId);
  assert.equal(fresh.looked, false);
  const current = fresh.drafts.find((d) => d.draftId === two.draftId);
  assert.equal(current?.rev, x.card(two).rev);
  await refused(
    looked(x, { epoch: seen.epoch, reviewId: seen.reviewId, there, revs: [one.rev] }),
    'conflict',
  );
  await refused(
    looked(x, { epoch: seen.epoch, reviewId: seen.reviewId, there: [one.draftId, one.draftId], revs }),
    'conflict',
  );
  await looked(x, { epoch: fresh.epoch, reviewId: fresh.reviewId, there: [one.draftId], revs: [one.rev] });
  assert.deepEqual([x.card(one).state, x.card(two).state], ['sent', 'open']);
  await refused(
    looked(x, { epoch: fresh.epoch, reviewId: fresh.reviewId, there: [one.draftId], revs: [one.rev] }),
    'conflict',
  );
});

for (const marked of [false, true])
  test(`x.restored: an older app gets update guidance without the review ID (marked=${marked})`, async (t) => {
    const x = await xDesk(t);
    const s = await x.draft(TEXT);
    const epoch = x.d.store.bumpEpoch('restore', 2);
    await x.d.phone.snapshot();
    const right = marked ? { epoch, there: [s.draftId], revs: [s.rev] } : { epoch, there: [] };
    const request = { clientOpId: randomUUID(), right };
    const send = () => x.d.phone.change('POST', `/accounts/${x.account}/x-looked`, request);
    await refused(send(), 'client_too_old');
    await refused(send(), 'client_too_old');
    assert.equal(x.card(s).state, 'open');
    assert.deepEqual(x.d.rows('SELECT who FROM x_looks'), []);
  });

test('x.restored: a marked draft needs its revision even with the current review ID', async (t) => {
  const x = await xDesk(t);
  const s = await x.draft(TEXT);
  const epoch = x.d.store.bumpEpoch('restore', 2);
  await x.d.phone.snapshot().catch(() => undefined);
  const page = await looked(x);
  assert.equal(page.looked, false);
  const reads = x.x.requests.length;
  assert.ok(page.reviewId);
  await refused(looked(x, { epoch, reviewId: page.reviewId, there: [s.draftId] }), 'conflict');
  assert.equal(x.card(s).state, 'open');
  assert.deepEqual(x.d.rows('SELECT who FROM x_looks'), []);
  assert.equal((await looked(x, { epoch, reviewId: page.reviewId, there: [] })).looked, true);
  assert.equal(x.x.requests.length, reads);
  assert.equal(x.d.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'], '1');
});

test('x.restored: reviewing an unmarked reopened draft clears only its restore pause', async (t) => {
  const x = await xDesk(t);
  const old = await x.draft(TEXT);
  const epoch = x.d.store.bumpEpoch('restore', 2, (tx) => {
    endDrafts(tx);
    tx.updateCard(old.cardId, { state: 'expired' });
  });
  await x.d.phone.snapshot().catch(() => undefined);
  x.d.signIn();
  await resumeUnread(x.d.phone);
  await x.d.phone.answer(old.cardId, { action: 'reopen' });
  const back = x.cards().find((d) => d.draftId === old.draftId && d.cardId !== old.cardId);
  assert.ok(back?.x?.mustLook);
  assert.ok(back.mayHaveGone);
  const { reviewId } = await looked(x);
  assert.ok(reviewId);
  await looked(x, { epoch, reviewId, there: [] });
  const now = x.card(back);
  assert.equal(now.x?.mustLook, undefined);
  assert.ok(!now.x?.says.some((line) => line.includes('Review your recent posts')));
  assert.deepEqual([now.rev, now.state, now.mayHaveGone], [back.rev, 'open', back.mayHaveGone]);
  assert.equal(x.card(old).state, 'expired');
  assert.equal((await x.prepare(now)).mayHaveGone, back.mayHaveGone);
  assert.equal(postings(x.x), 0);
});

test('x.restored: the notice reaches both accounts even when neither has a draft', async (t) => {
  const x = await xDesk(t);
  const accounts = [x.account, await x.connect(alex)].sort();
  const epoch = x.d.store.bumpEpoch('restore', 2);
  await x.d.phone.snapshot().catch(() => undefined);
  await x.d.thread();
  const waiting = (): string[] =>
    x.d
      .rows(
        `SELECT body ->> '$.opens.values.account' AS account FROM cards
         WHERE kind = 'notice' AND state = 'open' AND body ->> 'code' = 'x_must_look'`,
      )
      .map((row) => String(row['account']));
  for (const account of accounts) {
    assert.deepEqual(waiting(), [account]);
    const page = await looked({ d: x.d, account });
    assert.deepEqual([page.looked, page.drafts], [false, []]);
    assert.ok(page.reviewId);
    await looked({ d: x.d, account }, { epoch, reviewId: page.reviewId, there: [] });
  }
  assert.deepEqual(waiting(), []);
});

test('x.restored: a backup made before a post whose answer was lost: on the new Mac the owner says that it is there, and it goes no second time', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const x = await xDesk(t, { backup: { root: disk, key: JSON.stringify(key) } });
  const s = await x.draft(TEXT);
  await x.d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set = ''] = (await rested(x.d)).sets.map((one) => one.name);
  await x.d.host.port('backupService').idle();
  // The set knows the draft as one that nobody has sent. Now it goes, and nobody hears X's answer.
  x.x.troubles.push({ on: isPosting, does: 'lost' });
  const { actionId } = await x.tap(s, TEXT);
  await x.out();
  assert.equal(x.stateOf(actionId), 'unconfirmed');
  await x.d.host.port('backupService').idle();
  await x.d.stop();

  // As `onNewMac`, on the same internet.
  const mac = newMac(t, { disk, key, set });
  const d = await wholeDaemon(t, [], {
    ...{ web: x.web, rules: () => registerConnectGuard('test', () => null) },
    backup: { root: mac.backup.root, key: mac.secrets['backup.key'] ?? '' },
    again: { root: mac.root, secrets: mac.secrets },
  });
  const phone = await pairAgain(d, x.d.phone);
  await resume(phone);
  for (const name of ['x', 'outbound'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  const now = { d: { ...d, phone }, account: x.account };
  const card = (): DraftCard =>
    JSON.parse(String(d.rows('SELECT body FROM cards WHERE id = ?', s.cardId)[0]?.['body'])) as DraftCard;
  const notice = d.rows("SELECT body FROM cards WHERE kind = 'notice' AND body ->> 'code' = 'x_must_look'");
  assert.equal(notice.length, 1, 'nobody is told');
  assert.match(String(notice[0]?.['body']), /Review your recent posts on X.*Other pauses still apply/);
  assert.throws(() => d.store.readTx((r) => mustBeLooked(r, x.account)), { code: 'policy_blocked' });
  assert.throws(() => new Website({ d }).press(TEXT), { code: 'policy_blocked' });

  const seen = await looked(now);
  assert.ok(seen.reviewId);
  assert.equal(seen.looked, false);
  assert.deepEqual(
    seen.drafts.map((one) => one.draftId),
    [s.draftId],
    'what may have gone since is not shown',
  );
  const rev = seen.drafts[0]?.rev;
  assert.ok(rev !== undefined);
  const said = await looked(now, {
    epoch: seen.epoch,
    reviewId: seen.reviewId,
    there: [s.draftId],
    revs: [rev],
  });
  assert.equal(said.looked, true);
  assert.equal(card().state, 'sent');
  const held = d.rows('SELECT "from", state, ended FROM x_holds').map((h) => Object.values(h));
  assert.deepEqual(held, [['handoff', 'ended', 'there']]);
  assert.deepEqual([standing(x), postings(x.x)], [[TEXT], 1]);
  await d.stop();
});
