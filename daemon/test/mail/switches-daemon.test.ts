import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AutomationsAnswer, DraftCard } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { app } from '../support/connections-journey.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { MailBox } from '../support/fake-mail/box.ts';
import { startImap } from '../support/fake-mail/imap.ts';
import { startSmtp } from '../support/fake-mail/smtp.ts';
import { mailDaemon, signIn, switchMail, tapSend } from '../support/mail-daemon.ts';
import { UNDO_MS, says, writesToDana } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

// The daemon as it ships, with all of its modules, and accounts whose services would let it send. What keeps mail here, and
// keeps a new mail from starting work, is the owner's switch alone.

const MINUTE = 60_000;

interface Linked {
  d: WholeDaemon;
  account: string;
  box: MailBox;
  /** How many mails were handed over. */
  gone: () => number;
}
const WAYS = {
  /** A sign-in at Google with the right to write. */
  google: async (t: TestContext, turns: (seen: Seen) => Turn): Promise<Linked> => {
    const x = await mailDaemon(t, turns);
    const { mail: account } = await x.connect('google', sam);
    await signIn(x.d, x.auth.google, sam, account, { use: 'read_write' });
    return { d: x.d, account, box: x.mails.box(sam), gone: () => x.mails.taken.length };
  },
  /** A server with a password, which knows no right to read alone. */
  imap: async (t: TestContext, turns: (seen: Seen) => Turn): Promise<Linked> => {
    const { d, web } = await mailDaemon(t, turns);
    for (const name of ['connections', 'mail'])
      assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
    const [imap, smtp] = [await startImap(t, web), await startSmtp(t, web)];
    const [address, password] = ['sam@acorn.example', 'the word for the mail'];
    const box = new MailBox({ ...sam, id: address, email: address });
    imap.users.set(address, { password, box });
    smtp.users.set(address, password);
    const phone = app(d.phone);
    const { id } = await phone.add('imap_mail', 'personal');
    for (const [entry, value] of Object.entries({ address, password, server: 'imap.mail.me.com' }))
      await phone.enter(id, entry, value);
    assert.equal((await phone.check(id))['status'], 'connected');
    return { d, account: id, box, gone: () => smtp.taken.length };
  },
};
const WAY = ['google', 'imap'] as const;

for (const way of WAY)
  test(`mail.sending_off: ${way}: a draft is written and nothing leaves, whatever has a yes, until the owner has signed`, async (t) => {
    const { d, account, gone } = await WAYS[way](t, writesToDana);
    assert.equal(await d.host.need('outbound'), 'ready', d.lines.slice(-8).join(''));
    assert.equal(await d.ask(await d.thread(), 'Tell Dana where the key is.'), 'succeeded');
    const card = (): DraftCard => {
      const [row] = d.rows("SELECT body FROM cards WHERE kind = 'draft'");
      assert.ok(row !== undefined, d.lines.slice(-8).join(''));
      return JSON.parse(String(row['body'])) as DraftCard;
    };
    await assert.rejects(tapSend(d, card()), /policy_blocked/);
    assert.deepEqual([card().canSend, card().state], ['switched_off', 'open']);
    assert.deepEqual(d.rows('SELECT id FROM actions'), []);

    // A yes, and then the owner takes the switch back while the mail still waits.
    await switchMail(d, account, 'sends');
    const { actionId } = await tapSend(d, card());
    await switchMail(d, account, 'sends', false);
    await d.waited(UNDO_MS + 500);
    await until('it is the draft again', () => card().state === 'open');
    assert.match(card().notSent ?? '', /Sending is switched off for this account/);
    const [action] = d.rows('SELECT state, dispatched_at FROM actions WHERE id = ?', actionId);
    assert.deepEqual([action?.['state'], action?.['dispatched_at'], gone()], ['superseded', null, 0]);

    await switchMail(d, account, 'sends');
    await tapSend(d, card());
    await d.waited(UNDO_MS + 500);
    await until('it has gone', () => card().state === 'sent');
    assert.equal(gone(), 1);
  });

for (const way of WAY)
  test(`mail.starts_off: ${way}: new mail starts nothing until the owner has signed, and what came before that never does`, async (t) => {
    const { d, account, box, gone } = await WAYS[way](t, () => says('Seen.'));
    for (const name of ['scheduler', 'triggers'])
      assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
    const rules = automationApp(d.phone);
    const each = automation({
      ...{ slug: 'each', name: 'Each mail', prompt: 'Say that a mail came.' },
      trigger: {
        ...{ kind: 'message', account },
        filter: [{ field: 'authenticated', op: 'equals', value: 'false' }],
      },
    });
    await assert.rejects(rules.put(each), /policy_blocked/);
    assert.deepEqual(d.rows("SELECT slug FROM automations WHERE slug = 'each'"), []);

    await switchMail(d, account, 'starts_work');
    const made = await rules.put(each);
    if (!made.free) await rules.enable(made.ref);
    /** When it looked last, and null while it has no place in the mailbox. */
    const looked = (): number | null => {
      const [w] = d.rows("SELECT state FROM watches WHERE source = 'message:mail'");
      const state = w?.['state'];
      return typeof state === 'string' ? ((JSON.parse(state) as { at: number } | null)?.at ?? null) : null;
    };
    const begun = (): number => d.rows("SELECT id FROM occurrences WHERE automation = 'each'").length;
    await until('it knows its place', () => looked() !== null);

    /** What its own row says of it, and how many cards there are. */
    const row = async (): Promise<unknown> => {
      const { automations } = (await d.phone.call('GET', '/automations')) as unknown as AutomationsAnswer;
      const { enabled, holds, waits } =
        automations.find((a) => a.slug === 'each') ?? assert.fail('it is gone');
      return { enabled, holds, waits };
    };
    const cards = (): number => d.rows('SELECT id FROM cards').length;
    const runs = { enabled: true, holds: [], waits: undefined };
    assert.deepEqual(await row(), runs);
    const before = cards();

    await switchMail(d, account, 'starts_work', false);
    const waits = 'Waits: new mail may not start work in this account';
    assert.deepEqual(await row(), { ...runs, waits });
    box.put({ at: d.host.clock.now(), subject: 'While it is off' });
    await d.waited(MINUTE + 1000);
    await until('it has forgotten its place', () => looked() === null);
    assert.deepEqual([await row(), cards()], [{ ...runs, waits }, before], 'nobody is told in another way');
    await switchMail(d, account, 'starts_work');
    await d.waited(MINUTE + 1000);
    await until('it knows its place again', () => looked() !== null);
    assert.deepEqual(await row(), runs);
    const at = looked() ?? 0;
    await d.waited(MINUTE + 1000);
    await until('it has looked for news', () => (looked() ?? 0) > at);
    assert.equal(begun(), 0, 'a mail of the time while it was off started work');

    box.put({ at: d.host.clock.now(), subject: 'While it is on' });
    await d.waited(MINUTE + 1000);
    await until('the work has begun', () => begun() === 1);
    assert.equal(gone(), 0);
  });

test('mail.switches: what is signed says what it does, and names a mail account of the owner', async (t) => {
  const { d, account } = await WAYS.google(t, writesToDana);
  const asked = (key: string, value: true | false | null) =>
    d.phone.change('POST', '/policy/pending', { items: [{ kind: 'thing_setting', key, value }] });
  const said = async (key: string, value: true | null): Promise<string> => {
    const { diff } = await asked(key, value);
    return typeof diff === 'string' ? diff : assert.fail('it says nothing');
  };
  const text = await said(`mail:${account}:sends`, true);
  assert.match(text, /\(loosens\)[^]*Mail may go out from the account /);
  assert.ok(text.includes(sam.email), text);
  assert.match(await said(`mail:${account}:starts_work`, true), /New mail in the account .* may start/);
  await switchMail(d, account, 'sends');
  const off = await said(`mail:${account}:sends`, null);
  assert.match(off, /No mail goes out from the account /);
  // It takes away and gives nothing, so it holds at once, also while Xinu Host is silent.
  assert.doesNotMatch(off, /loosens/);
  const [suite] = d.rows("SELECT id FROM accounts WHERE kind = 'suite'");
  for (const [key, value] of [
    [`mail:${account}:sends`, false],
    [`mail:${account}:everything`, true],
    [`mail:${String(suite?.['id'])}:sends`, true],
    [`mail:acc_${'0'.repeat(26)}:sends`, true],
    ['mail:*:sends', true],
  ] as const)
    await assert.rejects(asked(key, value), /invalid_argument/, key);
});
