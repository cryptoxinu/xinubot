import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, NoticeCard } from '@xinu/proto';
import { VAULT_SENT } from '../../src/vault/sent-switch.ts';
import { sentThings } from '../../src/vault/sent.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { DANA, OWNER } from '../support/fake-slack/index.ts';
import { textOf } from '../support/loop-lab.ts';
import { type MailDaemon, mailDaemon } from '../support/mail-daemon.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { slackCall, slackDaemon } from '../support/slack-daemon.ts';
import { finds } from '../support/spellings.ts';
import { type VaultOwner, vaultOwner } from '../support/vault-owner.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { calls, everywhere, items, says } from '../vault/catch-lab.ts';

/* L84b: a password that somebody else sent the owner is kept with one tap, and no model and no app sees it. All made up. */

const SECRET = 'Kestrel-lamp-4471';
const MAIL = `Hi, here is your access.\nUser name: sam.w\nPassword: ${SECRET}\nSee you on Monday.`;

function opened(t: TestContext): void {
  VAULT_SENT.open = true;
  t.after(() => {
    VAULT_SENT.open = false;
  });
}
async function withVault(d: WholeDaemon): Promise<VaultOwner> {
  await d.phone.sync();
  await d.phone.connect();
  const owner = vaultOwner(d.phone, d.mac.vault);
  await owner.setUp();
  return owner;
}
const offers = (d: WholeDaemon): { state: string; thread: string; body: NoticeCard }[] =>
  d
    .rows(
      "SELECT state, thread_id, body FROM cards WHERE kind = 'notice' AND body LIKE '%sent_secret%' ORDER BY rowid",
    )
    .map((c) => ({
      ...{ state: String(c['state']), thread: String(c['thread_id']) },
      body: JSON.parse(String(c['body'])) as NoticeCard,
    }));
const keep = (d: WholeDaemon, sent: JsonObject): Promise<JsonObject> =>
  d.phone.change('POST', '/secrets/vault', { sent });
const mail = (operation: string, args: JsonObject): Turn =>
  calls('tool_call', { op: 'call', name: 'mail', operation, args });

async function withMail(
  t: TestContext,
): Promise<MailDaemon & { next: Turn[]; account: string; owner: VaultOwner }> {
  const next: Turn[] = [];
  const x = await mailDaemon(t, () => next.shift());
  const owner = await withVault(x.d);
  x.mails.box(sam).put({ id: 'm-1', thread: 't-1', subject: 'Your access', text: MAIL });
  const { mail: account } = await x.connect('google', sam);
  return { ...x, next, account, owner };
}
const refOf = (account: string, messageId: string, threadId = 't-1'): JsonObject => ({
  ...{ channel: 'mail', account, threadId, messageId },
});

test('daemon.received: a password in a mail is offered once below the talk, and one tap keeps it with its user name', async (t) => {
  opened(t);
  const x = await withMail(t);
  const { d, next, account, owner } = x;
  next.push(
    mail('read', { ref: refOf(account, 'm-1') }),
    mail('thread', { ref: refOf(account, 'm-1') }),
    says('Dana sent it.'),
  );
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'What did Dana send?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(d.script.seen.map(textOf).join('\n'), /\[removed: password\]/);
  const [offer, ...more] = offers(d);
  assert.equal(more.length, 0, 'read twice, offered once');
  assert.equal(offer?.thread, thread);
  assert.match(offer.body.text, /^A mail from “dana@firm\.example” has a password in it\./);
  assert.equal(offer.body.opens?.values?.['message'], 'm-1');
  assert.equal(items(d).length, 0, 'nothing is kept before the owner says so');

  const sent = { account, message: 'm-1' };
  const done = await keep(d, sent);
  const { item } = done['chip'] as { item: string };
  assert.deepEqual(await owner.open(item), { user: 'sam.w', password: SECRET });
  assert.match(String(items(d)[0]?.['title']), /from dana@firm\.example$/);
  assert.equal(offers(d)[0]?.state, 'resolved');
  assert.deepEqual(finds(SECRET, await everywhere(d)), []);
  assert.deepEqual(finds(SECRET, new Map([['the calls', JSON.stringify(d.server.calls())]])), []);
  assert.ok(!JSON.stringify(done).includes(SECRET));
  await assert.rejects(keep(d, sent), { code: 'conflict' });
  assert.equal(items(d).length, 1);
});

test('received.gone: a mail that nobody offered, or that is gone or has no password any more, puts nothing into the vault', async (t) => {
  opened(t);
  const x = await withMail(t);
  const { d, next, account, mails } = x;
  await assert.rejects(keep(d, { account, message: 'm-1' }), { code: 'conflict' });
  next.push(mail('read', { ref: refOf(account, 'm-1') }), says('Read.'));
  assert.equal(await d.ask(await d.thread(), 'Read it'), 'succeeded');
  assert.equal(offers(d).length, 1);
  mails.box(sam).remove('m-1');
  await assert.rejects(keep(d, { account, message: 'm-1' }), { code: 'not_found' });
  assert.equal(offers(d)[0]?.state, 'open');
  assert.equal(items(d).length, 0);
});

test('received.flood: a sender who fills the mailbox gets three lines in one talk at most, and a code of a sign-in gets none', async (t) => {
  opened(t);
  const { d, next, account, mails } = await withMail(t);
  const box = mails.box(sam);
  for (let n = 2; n < 8; n += 1)
    box.put({ id: `m-${n}`, thread: 't-1', subject: 'More', text: `Password: ${SECRET}-${n}` });
  box.put({
    id: 'c-1',
    thread: 't-2',
    subject: 'Your code',
    text: 'Your sign-in code is 482913. It lasts 10 minutes.',
  });
  next.push(mail('read', { ref: refOf(account, 'c-1', 't-2') }), says('A code.'));
  assert.equal(await d.ask(await d.thread(), 'Read the code'), 'succeeded');
  assert.equal(offers(d).length, 0);
  next.push(mail('thread', { ref: refOf(account, 'm-1') }), says('Many.'));
  assert.equal(await d.ask(await d.thread(), 'Read them'), 'succeeded');
  assert.equal(offers(d).length, 3);
});

test('received.slack: the same for a message in Slack, from a talk with one person', async (t) => {
  opened(t);
  const { d, there, account, next } = await slackDaemon(t);
  const owner = await withVault(d);
  const { ts } = there.say('D0DANA', DANA, `For the wifi. Password: ${SECRET}`);
  // What the owner wrote there themselves came from nobody else.
  there.say('D0DANA', OWNER, 'And mine. Password: Heron-5512-owl');
  next.push(slackCall('history', { channelId: 'D0DANA' }), says('Dana sent it.'));
  assert.equal(
    await d.ask(await d.thread(), 'What did Dana write?'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  const [offer, ...more] = offers(d);
  assert.deepEqual(more, []);
  assert.match(offer?.body.text ?? '', /^A Slack message from “Dana[^”]*” has a password in it\./);
  const done = await keep(d, { account, message: ts });
  const { item } = done['chip'] as { item: string };
  assert.equal((await owner.open(item))['password'], SECRET);
  assert.deepEqual(finds(SECRET, await everywhere(d)), []);
});

test('received.off: with the switch off nothing is offered and nothing is kept', async (t) => {
  VAULT_SENT.open = false;
  t.after(() => (VAULT_SENT.open = true));
  const { d, next, account } = await withMail(t);
  next.push(mail('read', { ref: refOf(account, 'm-1') }), says('Read.'));
  assert.equal(await d.ask(await d.thread(), 'Read it'), 'succeeded');
  assert.equal(offers(d).length, 0);
  await assert.rejects(keep(d, { account, message: 'm-1' }), { code: 'unsupported' });
});

test('received.things: links that sign in, codes and what is no secret stay out, and a name of a sender is one plain line', () => {
  const link = `https://shop.example/reset?token=${'a1b2c3d4'.repeat(3)}`;
  const { text, things } = sentThings(
    `Reset your password: ${link}\nYour code is 482913.\nPassword: ${SECRET}`,
    'Dana\n“x”\u202e',
  );
  const taken = things.flatMap((g) => g.fields.map((f) => [f.name, text.slice(f.start, f.end)]));
  assert.deepEqual(taken, [['password', SECRET]]);
  assert.match(things[0]?.title ?? '', / from Dana x$/);
  assert.deepEqual(sentThings('My number is 0171 555 0100, see you.', 'Dana').things, []);
  assert.deepEqual(sentThings(`Sign in here: ${link}`, 'Dana').things, []);
});
