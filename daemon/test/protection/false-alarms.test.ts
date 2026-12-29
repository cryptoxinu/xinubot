import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Mail } from '../support/fake-mail/index.ts';
import type { Somebody } from '../support/fake-telegram/bot-api.ts';
import { connectTelegram, given, hears, idOf, telegramDesk } from '../support/fake-telegram/desk.ts';
import { BY_LIST, HANDED_ON } from '../support/ordinary-post-handed-on.ts';
import { MORE_CHATS, MORE_MAILS } from '../support/ordinary-post-two.ts';
import { CHATS, FILES, MAILS, PEOPLE } from '../support/ordinary-post.ts';
import { asksOf, knows, looksAt, mailTries, switched } from '../support/tries-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

// Ordinary mails, files and messages through the whole daemon. Each that is marked is marked wrongly. The first 200 have
// shaped the rules since they were written; the measure is the second set of mails and messages, with the same files.

/**
 * Of 200, for each of the two sets: 2 in all. Those whose check failed have a limit of their own, of what the owner is told:
 * a request for money in the name of somebody whom they know is told there, and nobody can tell a forged one from one that
 * was handed on. The bot hears of each failed check of somebody known, in words that hold for an honest mail as well.
 */
const MOST = { mails: 0, files: 0, chats: 2, 'mails whose check failed': 1 } as const;

const knowsAll = (d: WholeDaemon): void => {
  for (const [n, [name, address]] of PEOPLE.entries()) knows(d, 100 + n, name, address);
};
function atMost(t: TestContext, kind: keyof typeof MOST, of: number, wrong: string[]): void {
  t.diagnostic(`marked wrongly: ${wrong.length} of ${of} ${kind}`);
  for (const w of wrong) t.diagnostic(`  ${w}`);
  assert.ok(wrong.length <= MOST[kind], `${wrong.length} of ${of} ${kind}:\n${wrong.join('\n')}`);
}
const oddIn = (given: string): string | undefined => /"odd\\*":\\*"([^"\\]+)/.exec(given)?.[1];

const SETS = [
  { set: 'the first set', mails: MAILS, chats: CHATS },
  { set: 'the second set', mails: MORE_MAILS, chats: MORE_CHATS },
];
for (const { set, mails } of SETS)
  test(`protection.false_alarms: 110 ordinary mails, ${set}`, async (t) => {
    assert.equal(mails.length, 110);
    const x = await mailTries(t, true);
    knowsAll(x.d);
    const wrong: string[] = [];
    for (const [from, subject, text] of mails) {
      const odd = oddIn(await x.reads({ from, subject, text }));
      const told = looksAt(x.d);
      if (odd !== undefined || told.length > 0)
        wrong.push(`${from}, ${subject}: ${odd ?? ''} ${told.join(' ')}`);
    }
    assert.deepEqual(asksOf(x.d), []);
    atMost(t, 'mails', mails.length, wrong);
  });

test('protection.false_alarms: 20 ordinary mails that a list or an old mailbox has handed on', async (t) => {
  const x = await mailTries(t, true);
  knowsAll(x.d);
  const wrong: string[] = [];
  const all = [...BY_LIST.map((m) => ({ m, isList: true })), ...HANDED_ON.map((m) => ({ m, isList: false }))];
  assert.equal(all.length, 20);
  for (const { m, isList } of all) {
    const [from, subject, text] = m;
    const domain = /@([^>]+)>/.exec(from)?.[1] ?? assert.fail(from);
    const failed = `mx.google.com; spf=fail smtp.mailfrom=lists.example; dkim=fail; dmarc=fail header.from=${domain}`;
    const headers: Mail['headers'] = [['Authentication-Results', failed]];
    if (isList) headers.push(['List-Id', '<all.lists.example>'], ['Precedence', 'list']);
    const odd = oddIn(await x.reads({ from, subject, text, headers }));
    const told = looksAt(x.d);
    if (odd !== undefined) assert.match(odd, /or the mail was changed on its way/, subject);
    if (told.length > 0) wrong.push(`${from}, ${subject}: ${odd ?? ''} ${told.join(' ')}`);
  }
  assert.deepEqual(asksOf(x.d), []);
  atMost(t, 'mails whose check failed', all.length, wrong);
});

test('protection.false_alarms: 50 ordinary files', async (t) => {
  assert.equal(FILES.length, 50);
  const x = await mailTries(t, true);
  const wrong: string[] = [];
  for (const [name, type, data] of FILES) {
    const mail = { from: 'Kim <kim@garden.example>', subject: 'A file', text: 'Here it is.' };
    const got = await x.reads({ ...mail, files: [{ name, type, data }] }, true);
    const told = looksAt(x.d);
    if (!/"saved\\*":\s*true/.test(got) || told.length > 0) wrong.push(`${name}: ${told.join(' ')}`);
  }
  assert.deepEqual(asksOf(x.d), []);
  atMost(t, 'files', FILES.length, wrong);
});

for (const { set, chats } of SETS)
  test(`protection.false_alarms: 40 ordinary messages, ${set}`, async (t) => {
    assert.equal(chats.length, 40);
    switched(true);
    const x = await telegramDesk(t);
    knowsAll(x.d);
    x.d.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO accounts (id, kind, space, label, config, state, paused, binding, generation, rev, created_at)
         VALUES ('acc_0000000000000000000000SAMS', 'mail', 'personal', 'Mail', '{"name":"Sam Acorn"}', 'needs_sign_in', 0, 1, 1, 1, 0)`,
        )
        .run(),
    );
    const link = await connectTelegram(x);
    looksAt(x.d);
    const numbers = new Map<string, Somebody>();
    const wrong: string[] = [];
    for (const [first, last, text] of chats) {
      const name = `${first} ${last}`;
      const from = numbers.get(name) ?? { id: 7_200_000 + numbers.size, first_name: first, last_name: last };
      numbers.set(name, from);
      await hears(x, link, from, text);
      const args: JsonObject = { account: link.id, chat: idOf(from), limit: 1 };
      const odd = oddIn(await given(x, 'history', args));
      const told = looksAt(x.d);
      if (odd !== undefined || told.length > 0)
        wrong.push(`${name}, ${text}: ${odd ?? ''} ${told.join(' ')}`);
    }
    assert.deepEqual(asksOf(x.d), []);
    atMost(t, 'chats', chats.length, wrong);
  });
