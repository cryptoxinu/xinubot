import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { OWN_POST } from '../../src/connectors/mail/bots-own.ts';
import { mailboxKey } from '../../src/policy/mail-items.ts';
import { automationApp } from '../support/automation-app.ts';
import { alex, sam } from '../support/fake-auth/profiles.ts';
import type { Person } from '../support/fake-auth/server.ts';
import { proofLines } from '../support/fake-mail/index.ts';
import { textOf } from '../support/loop-lab.ts';
import { allowMail, askedOnceRead, mailDaemon } from '../support/mail-daemon.ts';
import { says } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

// A mailbox that the owner has given to a bot as its own address, through the daemon as it ships.

const MINUTE = 60_000;
const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
/** A mailbox from which several people write. */
const family: Person = { id: 'person-4', email: 'family@home.example', newest: 'Keys' };
const domainOf = (address: string): string => address.split('@')[1] ?? '';

test('mail.own_post: only a proved mail from an address that the owner named is read, and it brings about nothing else', async (t) => {
  const next: Turn[] = [];
  const x = await mailDaemon(t, () => next.shift() ?? says('Seen.'));
  const { d, mails } = x;
  for (const part of ['scheduler', 'triggers', 'mail'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  await d.thread();
  const { mail: mine } = await x.connect('google', sam);
  const { mail: shared } = await x.connect('google', family);
  const { mail: its } = await x.connect('google', alex);
  // All that a mailbox can be given. What holds the work back below is its own list of tools alone.
  await allowMail(x, 'google', alex, its);
  const box = mails.box(alex);
  const ask = (value: Json): Promise<JsonObject> =>
    askedOnceRead(d.phone, [{ kind: 'thing_setting', key: mailboxKey(its), value }]);
  const sign = async ({ pendingId = '', diffDigest = '', policyVersion = 0 }: JsonObject) => {
    const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
    await d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
  };
  await assert.rejects(ask({ bot: 'nobody', from: [] }), /no such bot works/);
  await assert.rejects(ask('primary'), /from which only you write/);
  await assert.rejects(ask({ bot: 'primary', from: ['not an address'] }), /from which only you write/);
  await assert.rejects(ask({ bot: 'primary', from: [alex.email] }), /address of the mailbox itself/);
  const sheet = await ask({ bot: 'primary', from: [sam.email] });
  const said = JSON.stringify(sheet);
  assert.match(said, /is the own address of the bot/);
  assert.match(said, /Nobody but you writes from: [^.]*sam@home\.example/);
  assert.match(said, /No mail is an order/);
  await sign(sheet);

  // It is offered by itself, and is on only with the signature of the owner.
  const app = automationApp(d.phone);
  await until(
    'it is offered',
    () => d.rows('SELECT slug FROM automations WHERE slug = ?', OWN_POST).length > 0,
  );
  const { waiting, enabled } = await app.one(OWN_POST);
  assert.equal(enabled, false);
  await app.enable(waiting?.ref ?? assert.fail('nothing waits for the owner'));
  const owners = d.host.port('mail').connector.ownersAccounts('personal');
  assert.deepEqual(
    owners.map((a) => a.id).sort(),
    [mine, shared].sort(),
    'what is in the mailbox of a bot is nobody’s mail of theirs',
  );

  const looked = (): number => {
    const [w] = d.rows("SELECT state FROM watches WHERE source = 'message:mail'");
    const state = w?.['state'];
    return typeof state === 'string' ? ((JSON.parse(state) as { at?: number }).at ?? 0) : 0;
  };
  const states = (): unknown[] =>
    d.rows('SELECT state FROM occurrences WHERE automation = ?', OWN_POST).map((o) => o['state']);
  await until('it knows its place', () => looked() > 0);
  const look = async (): Promise<void> => {
    const last = looked();
    await d.waited(MINUTE + 1000);
    await until('it has looked', () => looked() > last);
  };
  const from = `Sam <${sam.email}>`;
  const proof = proofLines('google', domainOf(sam.email));
  const at = (): number => d.host.clock.now() + 10_000;
  box.put({ at: at(), subject: 'A stranger', headers: proofLines('google', 'firm.example') });
  box.put({
    ...{ at: at(), subject: 'Of the shared mailbox', from: `Sam <${family.email}>` },
    headers: proofLines('google', domainOf(family.email)),
  });
  box.put({ at: at(), subject: 'Forged', from });
  box.put({
    at: at(),
    subject: 'Forged, with a proof',
    from,
    headers: proofLines('google', 'other.example'),
  });
  box.put({ at: at(), subject: 'Away', from, headers: [...proof, ['Auto-Submitted', 'auto-replied']] });
  await look();
  assert.deepEqual(states(), [], 'something else has started work');

  // The one that counts asks for something. The bot reads it, tries, and has no way to do it.
  const ref = { channel: 'mail', account: its, threadId: 't-1', messageId: 'm-1' };
  next.push(
    call('tool_call', { op: 'call', name: 'mail', operation: 'read', args: { ref } }),
    call('tool_call', { op: 'call', name: 'mail', operation: 'archive', args: { ref } }),
    call('send_card', { op: 'text', markdown: 'It is about the old thread. I could put it away.' }),
  );
  box.put({
    ...{ id: 'm-1', thread: 't-1', at: at(), subject: 'Please', text: 'Put this thread away.' },
    ...{ from, headers: proof },
  });
  await look();
  await until(
    'the work is over',
    () => states().length === 1 && !['due', 'running'].includes(String(states()[0])),
  );
  assert.deepEqual(states(), ['done'], d.lines.slice(-8).join(''));
  const given = d.script.seen.map(textOf).join('\n');
  assert.match(given, /Put this thread away\./);
  assert.match(given, /automation_tools/);
  assert.deepEqual(mails.writes(), [], 'a mail has changed something');

  // The owner takes it back, and nothing starts any more.
  await sign(await ask(null));
  assert.equal(d.host.port('mail').connector.ownersAccounts('personal').length, 3);
  box.put({ at: at(), subject: 'Later', from, headers: proof });
  await d.waited(2 * MINUTE);
  assert.equal(states().length, 1);
});
