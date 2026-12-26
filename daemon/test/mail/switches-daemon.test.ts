import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AutomationsAnswer, DraftCard, JsonObject } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { app } from '../support/connections-journey.ts';
import { sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { MailBox } from '../support/fake-mail/box.ts';
import { startImap } from '../support/fake-mail/imap.ts';
import { startSmtp } from '../support/fake-mail/smtp.ts';
import { askedOnceRead, mailDaemon, signIn, switchMail, tapSend } from '../support/mail-daemon.ts';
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
    assert.equal(card().canSend, undefined, 'the card still says that it is switched off');
    const { actionId } = await tapSend(d, card());
    await switchMail(d, account, 'sends', false);
    await d.waited(UNDO_MS + 500);
    await until('it is the draft again', () => card().state === 'open');
    const isKept = (id: string): void => {
      assert.match(card().notSent ?? '', /Sending was switched off for this account/);
      const [action] = d.rows('SELECT state, dispatched_at FROM actions WHERE id = ?', id);
      assert.deepEqual([action?.['state'], action?.['dispatched_at'], gone()], ['superseded', null, 0]);
    };
    isKept(actionId);

    // Or in the moment after it was looked at once more and before it is on its way.
    await switchMail(d, account, 'sends');
    const { actionId: next } = await tapSend(d, card());
    t.after(() => watchFaults(null));
    watchFaults(async (point) => {
      if (point !== 'before_dispatch_commit') return;
      watchFaults(null);
      await switchMail(d, account, 'sends', false);
    });
    await d.waited(UNDO_MS + 500);
    await until('it is the draft once more', () => card().state === 'open');
    isKept(next);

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
    const watch = (): { at?: number; activation?: string } => {
      const [w] = d.rows("SELECT state FROM watches WHERE source = 'message:mail'");
      return (JSON.parse((w?.['state'] as string | null) ?? '{}') ?? {}) as ReturnType<typeof watch>;
    };
    /** When it looked last, and null while it has no place in the mailbox. */
    const looked = (): number | null => watch().at ?? null;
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
    // The time stands still: once it is on, nobody waits a minute for the first look.
    await switchMail(d, account, 'starts_work');
    await until('it knows its place again', () => looked() !== null);
    assert.deepEqual(await row(), runs);
    const at = looked() ?? 0;
    await d.waited(MINUTE + 1000);
    await until('it has looked for news', () => (looked() ?? 0) > at);
    assert.equal(begun(), 0, 'a mail of the time while it was off started work');

    box.put({ at: d.host.clock.now(), subject: 'While it is on' });
    await d.waited(MINUTE + 1000);
    await until('the work has begun', () => begun() === 1);

    // Off, a mail, and on again before anybody has looked.
    await switchMail(d, account, 'starts_work', false);
    box.put({ at: d.host.clock.now(), subject: 'Between two looks' });
    const { activation } = watch();
    await switchMail(d, account, 'starts_work');
    await until('it began anew', () => looked() !== null && watch().activation !== activation);
    for (let n = 0; n < 2; n += 1) {
      const last = looked() ?? 0;
      await d.waited(MINUTE + 1000);
      await until('it has looked again', () => (looked() ?? 0) > last);
    }
    assert.equal(begun(), 1, 'a mail from between two looks started work');
    box.put({ at: d.host.clock.now(), subject: 'And on for good' });
    await d.waited(MINUTE + 1000);
    await until('the next work has begun', () => begun() === 2);
    assert.equal(gone(), 0);
  });

test('mail.switches_unread: nothing is switched on for an address that nobody has read under this sign-in', async (t) => {
  const x = await mailDaemon(t, writesToDana);
  const { d, mails, auth } = x;
  const switches = (account: string) => ['sends', 'starts_work'].map((of) => `mail:${account}:${of}`);
  const ask = (key: string, value: true | null) =>
    d.phone.change('POST', '/policy/pending', { items: [{ kind: 'thing_setting', key, value }] });
  const textOf = ({ diff }: JsonObject): string => (typeof diff === 'string' ? diff : assert.fail('no text'));
  /** The service does not say whose mailbox it is, from when `isTime` on. */
  const held = (isTime: () => boolean): (() => void) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    mails.before = (one) => (one.path === '/profile' && isTime() ? promise : Promise.resolve());
    return () => {
      mails.before = () => Promise.resolve();
      resolve();
    };
  };
  const addressOf = (id: string): unknown =>
    d.rows("SELECT json_extract(config, '$.address') AS a FROM accounts WHERE id = ?", id)[0]?.['a'];

  const { mail: account } = await x.connect('google', sam);
  await until('the address is read', () => addressOf(account) === sam.email);
  const shown = await ask(`mail:${account}:sends`, true);
  assert.ok(textOf(shown).includes(sam.email));

  // Nobody can say whose it was, and somebody else signs in. Once that is in force, the address is asked for.
  const binding = (): unknown => d.rows('SELECT binding FROM accounts WHERE id = ?', account)[0]?.['binding'];
  const was = binding();
  let letGo = held(() => binding() !== was);
  d.store.tx((tx) => tx.prepare('UPDATE accounts SET identity_key = NULL').run());
  await signIn(d, auth.google, samAtWork, account);
  assert.equal(addressOf(account), sam.email, 'the address of the one before still stands there');
  for (const key of switches(account)) {
    await assert.rejects(ask(key, true), /is not read yet/, key);
    assert.ok(!textOf(await ask(key, null)).includes(sam.email), 'the sheet names somebody else');
  }
  // What was shown for the one before is signed by nobody for this one.
  const sign = async (asked: JsonObject): Promise<unknown> => {
    const { pendingId = '', diffDigest = '', policyVersion = 0 } = asked;
    const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
    return d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
  };
  await assert.rejects(sign(shown));
  letGo();
  await until('the new address is read', () => addressOf(account) === samAtWork.email);
  await assert.rejects(sign(shown), 'a sheet with the address of the one before');
  const fresh = await ask(`mail:${account}:sends`, true);
  assert.ok(textOf(fresh).includes(samAtWork.email));
  await sign(fresh);

  // One that was never read, or by a version that did not say when: whoever asks for the switch has it read.
  letGo = held(() => true);
  d.store.tx((tx) =>
    tx.prepare("UPDATE accounts SET config = json_remove(config, '$.readUnder') WHERE id = ?").run([account]),
  );
  await assert.rejects(ask(`mail:${account}:starts_work`, true), /is not read yet/);
  letGo();
  await switchMail(d, account, 'starts_work');

  // Without a sign-in nobody can ask, and the owner hears what to do.
  d.store.tx((tx) =>
    tx
      .prepare(
        "UPDATE accounts SET state = 'needs_sign_in', config = json_remove(config, '$.readUnder') WHERE id = ?",
      )
      .run([account]),
  );
  await assert.rejects(ask(`mail:${account}:sends`, true), /sign in to this mail account first/);
});

test('mail.switches: what is signed says what it does, and names a mail account of the owner', async (t) => {
  const { d, account } = await WAYS.google(t, writesToDana);
  const asked = (key: string, value: true | false | null) =>
    d.phone.change('POST', '/policy/pending', { items: [{ kind: 'thing_setting', key, value }] });
  const said = async (key: string, value: true | null): Promise<string> => {
    const { diff } = await askedOnceRead(d.phone, [{ kind: 'thing_setting', key, value }]);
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
