import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { changeAttempt, endAttempt, insertAttempt } from '../../src/credentials/rows.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import { CARD } from '../support/temp-store.ts';
import { SHOP, says, signsIn, useLab } from '../support/vault-use-lab.ts';

const ASK = `Sign in to ${SHOP} and tell me about my orders.`;
const TEXTS = 'acc_01JZ0000000000000000000009';
const SENDER = 'ExampleShop';
const [FIRST, SECOND] = ['482913', '730218'];

test('daemon.credentials_codes: once the owner has signed the sender, the code of a kept login is read and nobody types it', async (t) => {
  const texts: { sender: string; code: string }[] = [];
  const turns = [signsIn(), says('In.'), signsIn(), says('In.'), signsIn(), says('By hand, then.')];
  const x = await useLab(t, turns, { texts });
  const { phone, store, host } = x.d;
  await x.keep();
  store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'messages', 'Messages', 'ok', 0, 1, 1, 1, '{}', 1)`,
      )
      .run([TEXTS]),
  );
  const signsInOnce = async (): Promise<string> => {
    // The site has asked for a password since, or else nobody has to sign in there.
    for (const use of x.uses()) host.port('signInBrowser').sites.signedOut(String(use['account_id']));
    const run = (await phone.send(await x.d.thread(), ASK))['runId'] as string;
    assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));
    await x.allow();
    await x.d.settled(run, 'needs_owner');
    return run;
  };
  const run = await signsInOnce();
  const account = x.uses()[0]?.['account_id'] as string;

  // By hand, with a code that the owner typed. The sheet itself needs a page, so its row is written here.
  const now = host.clock.now();
  store.tx((tx) => {
    const who = { id: 'try-1', account, card: CARD, device: phone.id, run, lease: 'lse_1' };
    insertAttempt(tx, { ...who, document: 'd', binding: 1, stage: 's', endsAt: now + 60_000 }, now);
    changeAttempt(tx, 'try-1', { phase: 'code' });
    endAttempt(tx, 'try-1', 'ok', now);
  });
  texts.push({ sender: SENDER, code: FIRST });
  const codes = host.port('signInCodes');
  await codes.find({ signIn: 'try-1', account, typed: codes.mark(FIRST) });
  const [card] = x.d.rows("SELECT body FROM cards WHERE json_extract(body, '$.code') = 'code_source'");
  const offer = (JSON.parse(card?.['body'] as string) as { codes: JsonObject }).codes;
  assert.deepEqual([offer['source'], offer['sender']], [TEXTS, SENDER]);
  const authority = phone.own({ kind: 'code_source', account, source: TEXTS, sender: SENDER });
  await phone.change('POST', `/accounts/${account}/code-source`, {
    authority: authority as unknown as JsonObject,
  });

  texts.splice(0, 1, { sender: SENDER, code: SECOND });
  Object.assign(x.page, { answers: 'code', code: SECOND });
  await signsInOnce();
  assert.deepEqual(x.page.typed.at(-1), { code: SECOND });
  assert.equal(x.uses().at(-1)?.['outcome'], 'ok');

  await phone.change('DELETE', `/accounts/${account}/code-source`, {});
  await signsInOnce();
  assert.notDeepEqual(x.page.typed.at(-1), { code: SECOND }, 'after “Stop” the owner is asked');
  const left = new Map<string, Buffer | string>([
    ...filesIn(x.d.root),
    ...withTables(x.d.root, ({ tables }) => tables),
    ['the log', x.d.lines.join('')],
    ['the requests to the model', x.d.script.seen.map((s) => JSON.stringify(s)).join('')],
  ]);
  for (const code of [FIRST, SECOND]) assert.deepEqual(finds(code, left), []);
});
