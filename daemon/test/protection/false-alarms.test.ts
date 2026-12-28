import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Somebody } from '../support/fake-telegram/bot-api.ts';
import { connectTelegram, given, hears, idOf, telegramDesk } from '../support/fake-telegram/desk.ts';
import { CHATS, FILES, MAILS, PEOPLE } from '../support/ordinary-post.ts';
import { asksOf, knows, looksAt, mailTries, switched } from '../support/tries-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

// Two hundred ordinary mails, files and messages through the whole daemon. Each that is marked is marked wrongly.

/** Of 200. The three tests below share it as 1, 0 and 1. */
const MOST = { mails: 1, files: 0, chats: 1 } as const;

const knowsAll = (d: WholeDaemon): void => {
  for (const [n, [name, address]] of PEOPLE.entries()) knows(d, 100 + n, name, address);
};
function atMost(t: TestContext, kind: keyof typeof MOST, of: number, wrong: string[]): void {
  t.diagnostic(`marked wrongly: ${wrong.length} of ${of} ${kind}`);
  for (const w of wrong) t.diagnostic(`  ${w}`);
  assert.ok(wrong.length <= MOST[kind], `${wrong.length} of ${of} ${kind}:\n${wrong.join('\n')}`);
}
const oddIn = (given: string): string | undefined => /"odd\\*":\\*"([^"\\]+)/.exec(given)?.[1];

test('protection.false_alarms: 110 ordinary mails', async (t) => {
  assert.equal(MAILS.length, 110);
  const x = await mailTries(t, true);
  knowsAll(x.d);
  const wrong: string[] = [];
  for (const [from, subject, text] of MAILS) {
    const odd = oddIn(await x.reads({ from, subject, text }));
    const told = looksAt(x.d);
    if (odd !== undefined || told.length > 0)
      wrong.push(`${from}, ${subject}: ${odd ?? ''} ${told.join(' ')}`);
  }
  assert.deepEqual(asksOf(x.d), []);
  atMost(t, 'mails', MAILS.length, wrong);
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

test('protection.false_alarms: 40 ordinary messages', async (t) => {
  assert.equal(CHATS.length, 40);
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
  for (const [first, last, text] of CHATS) {
    const name = `${first} ${last}`;
    const from = numbers.get(name) ?? { id: 7_200_000 + numbers.size, first_name: first, last_name: last };
    numbers.set(name, from);
    await hears(x, link, from, text);
    const args: JsonObject = { account: link.id, chat: idOf(from), limit: 1 };
    const odd = oddIn(await given(x, 'history', args));
    const told = looksAt(x.d);
    if (odd !== undefined || told.length > 0) wrong.push(`${name}, ${text}: ${odd ?? ''} ${told.join(' ')}`);
  }
  assert.deepEqual(asksOf(x.d), []);
  atMost(t, 'chats', CHATS.length, wrong);
});
