import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftCard, JsonObject } from '@xinu/proto';
import { app } from '../support/connections-journey.ts';
import { sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { lineIn } from '../support/fake-mail/arrived.ts';
import { MailBox } from '../support/fake-mail/box.ts';
import { startImap } from '../support/fake-mail/imap.ts';
import { startSmtp } from '../support/fake-mail/smtp.ts';
import { textOf } from '../support/loop-lab.ts';
import { allowMail, mailDaemon, tapSend } from '../support/mail-daemon.ts';
import { DANA, UNDO_MS, WROTE, desk, says } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';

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

test('mail.from_changed: the owner sees from whom it goes now before it goes', async (t) => {
  const x = await desk(t, 'google');
  const { d, mails } = x;
  const known = "SELECT 1 FROM accounts WHERE id = ? AND json_extract(config, '$.address') IS NOT NULL";
  const change = (sql: string, ...values: string[]): void =>
    void d.store.tx((tx) => tx.prepare(`UPDATE accounts SET config = ${sql} WHERE id = ?`).run(values));
  // It is read anew beside this sign-in, and that has to be over before another one is written there.
  change("json_remove(config, '$.address')", x.account);
  await allowMail(x, 'google', samAtWork, x.account);
  await until('it knows whose mail it is', () => d.rows(known, x.account).length > 0);
  const s = await x.draft();
  const from = (): unknown => (x.now(s).target as unknown as JsonObject)['from'];
  assert.deepEqual(from(), { address: samAtWork.email });

  // The same sign-in, and the owner has chosen another address for it at the service.
  const other = 'office@firm.example';
  const { actionId } = await x.send(s);
  change("json_set(config, '$.address', ?)", other, x.account);
  await d.waited(UNDO_MS + 500);
  await until('it is the draft again', () => x.now(s).state === 'open');
  assert.equal(x.action(actionId)['state'], 'superseded');
  assert.match(x.now(s).notSent ?? '', /the address it goes from has changed/);
  await assert.rejects(x.send(x.now(s)), /conflict/);
  assert.deepEqual([from(), mails.taken], [{ address: other }, []]);

  await x.send(x.now(s));
  await d.waited(UNDO_MS + 500);
  await until('it has gone', () => x.now(s).state === 'sent');
  assert.deepEqual(
    mails.taken.map((m) => lineIn(m.lines, 'From')),
    [other],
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

test('mail.other_account: somebody else signs in after the yes, and nothing goes for them without a yes of its own', async (t) => {
  const draft = { op: 'draft', channel: 'mail', brief: 'the key is at the front desk', subject: 'The key' };
  const x = await mailDaemon(t, (seen) => {
    if (/^BRIEF /m.test(textOf(seen))) return says(JSON.stringify({ text: WROTE, missing: [] }));
    if (seen.blocks.at(-1)?.type === 'tool_result') return says('It is on the card.');
    const args: JsonObject = { ...draft, recipients: [{ handle: DANA }] };
    return { events: [{ tool_call: { name: 'draft_message', args } }, { stop: 'tool_calls' }] };
  });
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
