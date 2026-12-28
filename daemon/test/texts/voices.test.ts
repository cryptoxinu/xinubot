import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ErrorCode } from '@xinu/proto';
import { membersDigest } from '../../src/connectors/apple-messages/members.ts';
import {
  chatFor,
  textSamples,
  textTargets,
  textThreads,
} from '../../src/connectors/apple-messages/voices.ts';
import { XinuError } from '../../src/errors.ts';
import type { Account, ThreadRef } from '../../src/voices/types.ts';
import { type TextParts, textParts } from '../support/text-parts.ts';

const [NORA, KIM, LEE] = ['+12125550101', '+12125550102', '+12125550103'];
const fails = (code: ErrorCode) => (e: unknown) => e instanceof XinuError && e.code === code;
const parts = (x: TextParts) => ({ clock: x.clock, store: x.store, texts: x.connector, mask: x.mask });
const at = (x: TextParts): Account => ({ id: x.account }) as Account;
const threadOf = (x: TextParts, chat: string): ThreadRef =>
  ({ channel: 'text', account: x.account, chat }) as ThreadRef;

test('texts.uncertain: the one chat that is meant is found, or it is refused in words that say what to ask', async (t) => {
  const x = await textParts(t);
  const { texts } = x;
  const find = (to: string[], thread?: string) =>
    chatFor(x.connector, x.account, to, thread === undefined ? undefined : threadOf(x, thread));
  const sms = texts.chat([NORA], { chat: 'SMS;-;nora', service: 'sms' });
  texts.says(sms, 'Old.');
  await x.clock.advance(1000);
  const newest = texts.chat([NORA]);
  texts.says(newest, 'New.');
  assert.equal((await find([NORA])).chat, newest.chat, 'the newest chat with one person');
  assert.equal((await find([NORA], sms.chat)).chat, sms.chat, 'the one that is answered');
  assert.deepEqual(await find([KIM]), { chat: `new:${KIM}`, members: [KIM] }, 'nobody has written yet');
  assert.deepEqual(
    await find([KIM], newest.chat),
    { chat: `new:${KIM}`, members: [KIM] },
    'never a stranger’s chat',
  );

  await assert.rejects(find([NORA, KIM]), fails('unsupported'), 'no such group');
  const group = texts.chat([NORA, KIM]);
  texts.says(group, 'Hello.');
  assert.equal((await find([KIM, NORA])).chat, group.chat);
  assert.notEqual((await find([NORA])).chat, group.chat, 'one of them is not the group');
  const other = texts.chat([KIM, NORA]);
  texts.says(other, 'Hello.');
  await assert.rejects(find([NORA, KIM]), fails('ambiguous_target'));
  assert.equal((await find([NORA, KIM], other.chat)).chat, other.chat);
  await assert.rejects(find([NORA, KIM, LEE], group.chat), fails('unsupported'), 'one more than is in it');
  for (const wrong of [['212 555 0101'], ['SHOP'], [], [NORA, 'Kim']])
    await assert.rejects(find(wrong), fails('invalid_argument'));
});

test('texts.targets: the card says who is in the chat, by the names that the owner knows', async (t) => {
  const x = await textParts(t);
  x.make('Nora Vale', [{ kind: 'phone', value: NORA }]);
  const chat = x.texts.chat([NORA]);
  x.texts.says(chat, 'Hello.');
  const targets = textTargets(parts(x));
  assert.deepEqual(await targets.build(at(x), [{ kind: 'to', handle: NORA }] as never), {
    ...{ channel: 'text', account: x.account, chat: chat.chat, participants: [NORA] },
    ...{ membersDigest: membersDigest([NORA]), attachments: [] },
  });
  assert.equal(await targets.nameOf?.(at(x), NORA), 'Nora Vale');
  assert.equal(await targets.nameOf?.(at(x), KIM), null);
});

test('texts.excerpt: what was said is from outside, each line has its writer, and secrets stay out', async (t) => {
  const x = await textParts(t);
  const { texts } = x;
  x.make('Nora Vale', [{ kind: 'phone', value: NORA }]);
  const chat = texts.chat([NORA]);
  texts.says(chat, 'Your verification code is 482913.');
  const asked = texts.says(chat, 'Six or seven?', { notRead: [{ kind: 'image', name: 'IMG_1.heic' }] });
  const own = texts.says(chat, 'Seven.', { sender: 'owner' });
  const threads = textThreads(parts(x));
  const e = await threads.excerpt(threadOf(x, chat.chat), 1000);
  assert.equal(e.origin, 'untrusted');
  assert.ok(e.labels.untrusted && e.labels.private);
  assert.match(e.text, /Nora Vale\]\nSix or seven\?\n\[photo "IMG_1\.heic", not read\]/);
  assert.match(e.text, /the owner\]\nSeven\./);
  assert.doesNotMatch(e.text, /482913/);
  assert.deepEqual([e.newest?.id, e.newest?.own, e.newestIncomingId], [own.id, true, asked.id]);

  assert.deepEqual(await threads.ownLast(at(x), [NORA]), ['Seven.']);
  // What was said in a group is no example of how one of them is written to.
  const group = texts.chat([KIM, LEE]);
  texts.says(group, 'To both.', { sender: 'owner' });
  assert.deepEqual(await threads.ownLast(at(x), [KIM]), []);
  assert.deepEqual(await threads.ownLast(at(x), [KIM, LEE]), ['To both.']);
});

test('texts.samples: only the owner’s own words, to people whose audience they have confirmed, and none with a secret', async (t) => {
  const x = await textParts(t);
  const { texts } = x;
  const nora = x.make('Nora Vale', [{ kind: 'phone', value: NORA }]);
  x.says(nora.entityId, 'friend');
  x.make('Kim Reed', [{ kind: 'phone', value: KIM }]);
  const since = x.clock.now() - 1000;
  const chat = texts.chat([NORA]);
  texts.says(chat, 'Too old.', { sender: 'owner', at: since - 1 });
  texts.says(chat, 'Theirs.');
  texts.says(chat, 'Mine, an answer.', { sender: 'owner' });
  texts.says(chat, 'The verification code is 482913.', { sender: 'owner' });
  texts.says(texts.chat([KIM]), 'Nobody said who that is.', { sender: 'owner' });
  const self = texts.chat([NORA], { chat: 'me', own: true });
  texts.says(self, 'A note to myself.', { sender: 'owner' });
  const batches = await textSamples(parts(x))(at(x), { since, limit: 50 });
  assert.deepEqual(
    batches.map((b) => [b.audience, b.items.map((i) => [i.text, i.reply])]),
    [['friend', [['Mine, an answer.', true]]]],
  );
});
