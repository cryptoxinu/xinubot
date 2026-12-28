import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { DraftCard, JsonObject, XLookedAnswer } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { registerConnectGuard } from '../../src/connections/registry.ts';
import { mustBeLooked } from '../../src/connectors/x/looked.ts';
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
  assert.deepEqual([seen.looked, seen.posts?.map((p) => p.text)], [false, ['An older post.']], seen.why);
  await refused(looked(x, { epoch: seen.epoch - 1, there: [] }), 'stale_epoch');
  assert.equal((await looked(x, { epoch: seen.epoch, there: [] })).looked, true);
  await x.tap(x.card(plain), TEXT);
  await x.out();
  assert.deepEqual([standing(x), postings(x.x)], [['An older post.', TEXT], 1]);
  assert.doesNotThrow(() => site.press('Something else.'));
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
  assert.equal(seen.looked, false);
  assert.deepEqual(
    seen.drafts.map((one) => one.draftId),
    [s.draftId],
    'what may have gone since is not shown',
  );
  const said = await looked(now, { epoch: seen.epoch, there: [s.draftId] });
  assert.equal(said.looked, true);
  assert.equal(card().state, 'sent');
  const held = d.rows('SELECT "from", state, ended FROM x_holds').map((h) => Object.values(h));
  assert.deepEqual(held, [['handoff', 'ended', 'there']]);
  assert.deepEqual([standing(x), postings(x.x)], [[TEXT], 1]);
  await d.stop();
});
