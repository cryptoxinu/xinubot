import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftCard, JsonObject } from '@xinu/proto';
import { app } from '../support/connections-journey.ts';
import { sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { lineIn } from '../support/fake-mail/arrived.ts';
import { MailBox } from '../support/fake-mail/box.ts';
import { startImap } from '../support/fake-mail/imap.ts';
import { startSmtp } from '../support/fake-mail/smtp.ts';
import { allowMail, mailDaemon, signIn, switchMail, tapSend } from '../support/mail-daemon.ts';
import { DANA, UNDO_MS, WROTE, desk, writesToDana } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

/** What counts of the two switches of this account. */
const signedFor = (d: WholeDaemon, account: string): string[] =>
  d
    .rows(
      "SELECT key FROM policy_items WHERE state = 'in_force' AND key LIKE ? ORDER BY key",
      `mail:${account}:%`,
    )
    .map((row) => String(row['key']));
/** What the cards say of a switch that has ended, with the name of the account left out. */
const told = (d: WholeDaemon): string[] =>
  d
    .rows("SELECT body FROM cards WHERE kind = 'notice' ORDER BY id")
    .map((row) => JSON.parse(String(row['body'])) as { code: string; text: string })
    .filter((body) => body.code === 'mail_switched_off')
    .map((body) => body.text.replace(/“[^”]*”/, 'X'));
const bothOff = (why: string): string =>
  `The mail account X ${why}, so no mail goes out from it, and new mail in it starts no work until you switch that on again.`;

// A mail that is gone cannot be taken back. Here the owner has said yes, and until it goes something is not as it was.

const EVE = 'eve@bad.example';

test('mail.approval_binding: what is not exactly what the owner said yes to does not go', async (t) => {
  const x = await desk(t, 'google');
  const { d, mails } = x;
  await allowMail(x, 'google', samAtWork, x.account);
  const other = `${WROTE} Or ask Kim.`;
  const labels = { spaces: ['work'], private: true, untrusted: false, privateSources: [] };
  const { sha256 } = await d.host.port('blobs').put(
    // eslint-disable-next-line @typescript-eslint/require-await -- one piece, and nothing to wait for
    (async function* () {
      yield Buffer.from(other);
    })(),
    { mediaType: 'text/plain', origin: 'owner', maxBytes: 1000, labels },
  );
  const s = await x.draft();
  const run =
    (sql: string, ...values: (string | number)[]) =>
    (id: string): void =>
      void d.store.tx((tx) => tx.prepare(sql).run([...values, id]));
  const target = (path: string, value: unknown) =>
    run(
      `UPDATE actions SET target = json_set(target, '${path}', json(?)) WHERE id = ?`,
      JSON.stringify(value),
    );
  const changes: Record<string, (id: string) => void> = {
    'other words': run('UPDATE actions SET payload_blob = ? WHERE id = ?', sha256),
    'another reader': target('$.to', [EVE]),
    'one reader more': target('$.cc', [EVE]),
    'a hidden reader': target('$.bcc', [EVE]),
    'another subject': target('$.subject', 'The money'),
    'another sender': target('$.from', { address: EVE }),
    'a file': target('$.attachments', [{ name: 'a.txt', sha256, size: other.length }]),
    'another account': run('UPDATE actions SET account = ? WHERE id = ?', x.suite),
    'a signature that is none': run("UPDATE approvals SET signature = '' WHERE action_id = ?"),
    'a yes to something else': run(
      `UPDATE approvals SET body = replace(body, '"once"', '"task"') WHERE action_id = ?`,
    ),
    'a yes that was used': run('UPDATE approvals SET consumed_at = 1 WHERE action_id = ?'),
    'a card with other words': () => {
      const [row] = d.rows('SELECT body FROM cards WHERE id = ?', s.cardId);
      const body = { ...(JSON.parse(String(row?.['body'])) as DraftCard), text: other };
      d.store.tx((tx) => {
        tx.updateCard(s.cardId, { body });
      });
    },
  };
  for (const [what, change] of Object.entries(changes)) {
    const { actionId } = await x.send(x.now(s));
    change(actionId);
    await d.waited(UNDO_MS + 500);
    await until(`it is over with ${what}`, () => x.action(actionId)['state'] !== 'approved');
    assert.equal(x.action(actionId)['state'], 'superseded', what);
    assert.equal(x.now(s).state, 'open', what);
    assert.match(x.now(s).notSent ?? '', /^It was not sent\./, what);
    assert.deepEqual(mails.writes(), [], what);
  }
  // The same draft goes when nothing is touched.
  await x.send(x.now(s));
  await d.waited(UNDO_MS + 500);
  await until('it has gone', () => x.now(s).state === 'sent');
  assert.deepEqual(
    mails.taken.map((m) => m.text),
    [other],
  );
});

for (const p of ['google', 'microsoft'] as const)
  test(`mail.from_changed: ${p}: the owner sees from whom it goes now before it goes, whatever our own note of it says`, async (t) => {
    const x = await desk(t, p);
    const { d, mails } = x;
    await allowMail(x, p, samAtWork, x.account);
    await switchMail(d, x.account, 'starts_work');
    const box = mails.box(samAtWork);
    const s = await x.draft();
    const from = (): unknown => (x.now(s).target as unknown as JsonObject)['from'];
    assert.deepEqual(from(), { address: samAtWork.email });

    const noted = (): unknown =>
      d.rows("SELECT json_extract(config, '$.address') AS a FROM accounts WHERE id = ?", x.account)[0]?.['a'];
    /** The owner has said yes, and then something is not as it was. */
    const stopped = async (change: () => void): Promise<void> => {
      const { actionId } = await x.send(x.now(s));
      change();
      await d.waited(UNDO_MS + 500);
      await until('it is the draft again', () => x.now(s).state === 'open');
      assert.equal(x.action(actionId)['state'], 'superseded');
      assert.match(x.now(s).notSent ?? '', /^It was not sent\./);
      assert.deepEqual(mails.taken, []);
    };

    // The same sign-in, and the owner has chosen another address for it at the service. What they have switched on was for the
    // one of before, whoever finds it out.
    const other = 'office@firm.example';
    await stopped(() => void (box.address = other));
    assert.deepEqual([noted(), signedFor(d, x.account)], [other, []]);
    assert.deepEqual(told(d), [bothOff('has another address now')]);
    await assert.rejects(x.send(x.now(s)), /policy_blocked/);
    assert.deepEqual([x.now(s).canSend, mails.taken], ['switched_off', []]);

    // Switched on for this one, and the card shows it before it can have a yes.
    await switchMail(d, x.account, 'sends');
    await assert.rejects(x.send(x.now(s)), /conflict/);
    assert.deepEqual([from(), mails.taken], [{ address: other }, []]);

    // Another name alone is still the same address: it is shown, and what is switched on stays.
    await stopped(() => void (box.name = 'The Office'));
    assert.match(x.now(s).notSent ?? '', /from whom it goes has changed/);
    await assert.rejects(x.send(x.now(s)), /conflict/);
    assert.deepEqual(from(), { address: other, name: 'The Office' });
    assert.deepEqual([signedFor(d, x.account), told(d).length], [[`mail:${x.account}:sends`], 1]);

    await x.send(x.now(s));
    await d.waited(UNDO_MS + 500);
    await until('it has gone', () => x.now(s).state === 'sent');
    assert.deepEqual(
      mails.taken.map((m) => lineIn(m.lines, 'From')),
      [`"The Office" <${other}>`],
    );
  });

test('mail.paused_between: a pause of the account after the yes holds the mail, also when it ends at once', async (t) => {
  const x = await desk(t, 'google');
  const { d, mails } = x;
  const { phone } = d;
  await allowMail(x, 'google', samAtWork, x.account);
  const pause = (id: string) => phone.change('POST', `/accounts/${id}/pause`);
  const goOn = async (id: string): Promise<void> => {
    const items = [{ kind: 'thing_setting', key: `connection.${id}.paused`, value: false }];
    const asked = await phone.change('POST', '/policy/pending', { items });
    const { pendingId = '', diffDigest = '', policyVersion = 0 } = asked;
    const authority = phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
    await phone.change('POST', '/policy/confirm', { authority: { ...authority } });
  };
  const s = await x.draft();
  const rests = async (): Promise<void> => {
    await d.waited(UNDO_MS + 500);
    assert.deepEqual([x.now(s).state, x.now(s).held, mails.writes()], ['prepared', true, []]);
  };

  const first = await x.send(s);
  await pause(x.account);
  await rests();
  // "Send now" ends no pause.
  await phone.answer(s.cardId, { action: 'send_now', actionId: first.actionId });
  await until('it is the draft again', () => x.now(s).state === 'open');
  assert.match(x.now(s).notSent ?? '', /^It was not sent\./);
  assert.deepEqual(mails.writes(), []);
  await goOn(x.account);

  // The whole sign-in is paused for a moment, and the undo time still runs when it goes on.
  const second = await x.send(x.now(s));
  await pause(x.suite);
  await goOn(x.suite);
  await rests();
  await phone.answer(s.cardId, { action: 'send_now', actionId: second.actionId });
  await until('it has gone', () => x.now(s).state === 'sent');
  assert.equal(mails.taken.length, 1);
});

for (const p of ['google', 'microsoft'] as const)
  test(`mail.other_address: ${p}: what the owner has switched on ends when the same person signs in with another address`, async (t) => {
    const x = await desk(t, p);
    const { d, mails } = x;
    await allowMail(x, p, samAtWork, x.account);
    await switchMail(d, x.account, 'starts_work');
    // Where a card about this account stands.
    await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
    const address = (): unknown =>
      d.rows("SELECT json_extract(config, '$.address') AS a FROM accounts WHERE id = ?", x.account)[0]?.['a'];
    const again = () => signIn(d, x.auth[p], samAtWork, x.account, { use: 'read_write' });
    const both = [`mail:${x.account}:sends`, `mail:${x.account}:starts_work`];

    // The same person with the same address, and then with another name: nothing ends.
    mails.box(samAtWork).name = 'The Office';
    await again();
    const name = (): unknown =>
      d.rows("SELECT json_extract(config, '$.name') AS n FROM accounts WHERE id = ?", x.account)[0]?.['n'];
    await until('the name was read', () => name() === 'The Office');
    assert.deepEqual([signedFor(d, x.account), told(d)], [both, []]);

    const other = 'office@firm.example';
    mails.box(samAtWork).address = other;
    await again();
    await until('the address was read', () => address() === other);
    assert.deepEqual([signedFor(d, x.account), told(d)], [[], [bothOff('has another address now')]]);
    // For this one the owner can switch it on, and then it stays.
    await switchMail(d, x.account, 'sends');
    await again();
    await d.waited(1000);
    assert.deepEqual([signedFor(d, x.account), told(d).length], [both.slice(0, 1), 1]);
  });

test('mail.whose_answer: what the service said to the sign-in before this one counts for nothing, however late it comes', async (t) => {
  const x = await desk(t, 'google');
  const { d, mails } = x;
  await allowMail(x, 'google', samAtWork, x.account);
  await d.thread();
  const box = mails.box(samAtWork);
  const noted = (): unknown =>
    d.rows("SELECT json_extract(config, '$.address') AS a FROM accounts WHERE id = ?", x.account)[0]?.['a'];
  // The same person signs in twice, so nobody else is behind it. The question that follows the first sign-in waits for its
  // answer, and that says the address from which the owner has since gone.
  const [old, other] = [samAtWork.email, 'office@firm.example'];
  const [asked, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const inForce = (): unknown =>
    d.rows(
      "SELECT json_extract(config, '$.connection.inForce') AS n FROM accounts WHERE id = ?",
      x.suite,
    )[0]?.['n'];
  const was = inForce();
  let isHeld = false;
  mails.before = async (one) => {
    if (one.path !== '/profile' || inForce() === was) return;
    if (isHeld) return void (box.address = other);
    isHeld = true;
    asked.resolve();
    await held.promise;
    box.address = old;
  };
  const again = () => signIn(d, x.auth.google, samAtWork, x.account, { use: 'read_write' });
  await again();
  await asked.promise;
  await again();
  assert.deepEqual([noted(), signedFor(d, x.account).length], [old, 1]);
  held.resolve();
  await until('the address was read', () => noted() === other);
  await d.waited(1000);
  assert.deepEqual([noted(), signedFor(d, x.account), told(d).length], [other, [], 1]);
});

test('mail.other_account: somebody else signs in after the yes, and nothing goes for them without a yes of its own', async (t) => {
  const x = await mailDaemon(t, writesToDana);
  const { d } = x;
  for (const name of ['connections', 'mail', 'outbound'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  const [imap, smtp] = [await startImap(t, x.web), await startSmtp(t, x.web)];
  const [first, second, third] = ['sam@acorn.example', 'alex@acorn.example', 'kim@acorn.example'];
  const PASSWORD = 'the word for the mail';
  for (const address of [first, second, third]) {
    const box = new MailBox({ ...sam, id: address, email: address });
    imap.users.set(address, { password: PASSWORD, box });
    smtp.users.set(address, PASSWORD);
  }
  const phone = app(d.phone);
  const { id } = await phone.add('imap_mail', 'personal');
  const signIn = async (address: string): Promise<JsonObject> => {
    for (const [entry, value] of Object.entries({ address, password: PASSWORD, server: 'imap.mail.me.com' }))
      await phone.enter(id, entry, value);
    return phone.check(id);
  };
  const card = (): DraftCard => {
    const [row] = d.rows("SELECT body FROM cards WHERE kind = 'draft' ORDER BY id DESC LIMIT 1");
    assert.ok(row !== undefined, d.lines.slice(-8).join(''));
    return JSON.parse(String(row['body'])) as DraftCard;
  };

  assert.equal((await signIn(first))['status'], 'connected');
  for (const one of ['sends', 'starts_work'] as const) await switchMail(d, id, one);
  assert.equal(await d.ask(await d.thread(), 'Tell Dana where the key is.'), 'succeeded');
  const { actionId } = await tapSend(d, card());
  // Nobody had said whose the account is, so it cannot be told whether this is somebody else.
  d.store.tx((tx) => tx.prepare('UPDATE accounts SET identity_key = NULL WHERE id = ?').run([id]));
  assert.equal((await signIn(second))['status'], 'connected');
  // It is over with the sign-in itself, before its time comes.
  const [action] = d.rows('SELECT state FROM actions WHERE id = ?', actionId);
  assert.equal(action?.['state'], 'superseded');
  await d.waited(UNDO_MS + 500);
  assert.deepEqual([card().state, smtp.taken], ['open', []]);
  assert.match(card().notSent ?? '', /connected again/);
  // What the owner had switched on was for the first one, so it is off for this one, and a card says so.
  assert.deepEqual([signedFor(d, id), told(d)], [[], [bothOff('may belong to somebody else now')]]);
  await assert.rejects(tapSend(d, card()), /policy_blocked|conflict/);
  assert.deepEqual([card().canSend, smtp.taken], ['switched_off', []]);
  await switchMail(d, id, 'sends');

  // The card named the first one, so the owner sees the other address before they can say yes to it once more.
  const from = (): unknown => (card().target as unknown as JsonObject)['from'];
  assert.deepEqual(from(), { address: first });
  await assert.rejects(tapSend(d, card()), /conflict/);
  assert.deepEqual(from(), { address: second });
  await tapSend(d, card());
  await d.waited(UNDO_MS + 500);
  await until('it has gone', () => card().state === 'sent');
  const taken = (): unknown[] => smtp.taken.map((m) => [m.from, m.to]);
  assert.deepEqual(taken(), [[second, [DANA]]]);

  // From one whose it is known, a third person gets a connection of their own, and the yes stays with the second.
  assert.equal(await d.ask(await d.thread(), 'Tell Dana where the key is.'), 'succeeded');
  await tapSend(d, card(), 'Kim has the key now.');
  const asked = await signIn(third);
  assert.deepEqual([asked['status'], asked['why']], ['pending_identity', 'other_account']);
  const { choiceId = '' } = asked;
  assert.equal((await phone.finish(id, { choiceId, choice: 'move' })).status, 'connected');
  await d.waited(UNDO_MS + 500);
  await until('the other has gone', () => card().state === 'sent');
  assert.deepEqual(taken(), [
    [second, [DANA]],
    [second, [DANA]],
  ]);
});
