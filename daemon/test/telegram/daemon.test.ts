import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { dataDir } from '../../src/store/datadir.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import {
  KIM,
  LEE,
  type TelegramDesk,
  allow,
  cardOf,
  connectTelegram,
  drafts,
  given,
  hears,
  idOf,
  look,
  notices,
  passes,
  pasteToken,
  quiet,
  telegramDesk,
  texts,
} from '../support/fake-telegram/desk.ts';
import { PUBLIC } from '../support/fake-network.ts';
import { draftOnPhone, sameInternet, tapSend } from '../support/mail-daemon.ts';
import { UNDO_MS } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';

const MINUTE = 60_000;

/** The same internet for a daemon that is a process of its own, which can be killed. Gives what it is started with. */
async function onItsOwn({ d, web }: Pick<TelegramDesk, 'd' | 'web'>): Promise<NodeJS.ProcessEnv> {
  const folder = join(dirname(d.root), 'authority');
  mkdirSync(folder);
  web.net.places.set(`${PUBLIC.a}:443`, web.port);
  await d.phone.snapshot();
  return sameInternet(web, folder);
}

test('daemon.telegram: connected along the guide, a friend starts work once, is found, and is answered with one signature; a day later nothing goes', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const { bot, id, connection } = link;
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ slug: 'lee', name: 'When Lee writes', prompt: 'Say in one line what Lee wants.' },
      trigger: {
        ...{ kind: 'message', account: id },
        filter: [{ field: 'from', op: 'equals', value: idOf(LEE) }],
      },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  const states = (): unknown[] =>
    d.rows("SELECT state FROM occurrences WHERE automation = 'lee' ORDER BY id").map((o) => o['state']);
  await until(
    'it knows its place',
    () => d.rows("SELECT 1 FROM watches WHERE source = 'message:telegram' AND state IS NOT NULL").length > 0,
  );

  await hears(x, link, KIM, 'The lamp is green.');
  const at = Date.now();
  await hears(x, link, LEE, 'Dinner at six on Friday?', { at });
  const over = (): boolean => states().length > 0 && !states().some((s) => s === 'due' || s === 'running');
  await until('its work is over', over);
  assert.equal(states().length, 1, 'one firing, for Lee alone');
  await d.waited(2 * MINUTE);
  assert.equal(states().length, 1, 'and it is no second one');

  const told = await given(x, 'search', { query: 'dinner', account: id });
  assert.match(told, /Dinner at six on Friday\?/);
  const history = await given(x, 'history', { account: id, chat: idOf(LEE) });
  assert.match(history, /Dinner at six on Friday\?/);
  assert.match(history, /complete\\*":\s*false/);
  assert.ok(history.includes(new Date(Math.floor(at / 1000) * 1000).toISOString()), 'since when it is known');
  assert.doesNotMatch(history, /lamp is green/);

  const text = "I'll be there at six.";
  const card = await drafts(x, id, LEE, text);
  assert.ok(card.text.includes(text), card.text);
  assert.deepEqual([card.target.channel, card.state], ['text', 'open']);
  assert.ok(card.target.channel === 'text' && card.target.chat === idOf(LEE));
  assert.deepEqual(api.taken, [], 'nothing goes before the owner has signed');
  await tapSend(d, card);
  await d.waited(UNDO_MS + 500);
  await until('it has gone', () => cardOf(d, 'id = ?', card.cardId).state === 'sent');
  assert.deepEqual(api.taken, [
    {
      ...{ business_connection_id: connection, chat_id: LEE.id, text: card.text },
      link_preview_options: { is_disabled: true },
    },
  ]);

  await passes(x, link, 26);
  const late = await drafts(x, id, LEE, text);
  await assert.rejects(tapSend(d, late), /unsupported/);
  assert.equal(cardOf(d, 'id = ?', late.cardId).canSend, 'reply_window');
  await d.waited(UNDO_MS + 500);
  assert.equal(api.taken.length, 1, 'a day after the last word of Lee nothing goes');

  const asked = d.script.seen.length;
  for (let n = 0; n < 60; n += 1) {
    const before = api.count('getUpdates');
    api.flush(bot);
    await until('it asks again', () => api.count('getUpdates') > before && api.isQuiet(bot));
    await d.waited(MINUTE);
  }
  assert.equal(d.script.seen.length, asked, 'an hour without a message asks no model');
});

test('daemon.telegram_restart: what was kept and what came meanwhile is there once', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  await hears(x, link, LEE, 'Before.');
  await d.stop();
  const { bot, connection } = link;
  const id = api.write(bot, { chat: LEE, connection, text: 'Meanwhile.' });
  // The daemon was killed with the answer in its hands: the service gives the same once more.
  api.write(bot, { chat: LEE, connection, text: 'Meanwhile.', id });
  const y = await telegramDesk(t, { root: d.root, secrets: Object.fromEntries(d.mac.secrets) }, x);
  await quiet(y, bot);
  assert.deepEqual(texts(y.d), ['Before.', 'Meanwhile.']);
  assert.match(await given(y, 'history', { account: link.id, chat: idOf(LEE) }), /Meanwhile/);
});

// Where the daemon is killed, and whether the service had the message by then.
const KILLED = [
  ['after_dispatch_commit', 0],
  ['after_effect_call', 1],
] as const;
for (const [point, went] of KILLED)
  test(`tg.send_once: killed at ${point}, nobody knows whether it went, and the next daemon sends nothing again`, async (t) => {
    const x = await telegramDesk(t);
    const { d, api } = x;
    const link = await connectTelegram(x);
    await hears(x, link, LEE, 'Six or seven?');
    const card = await drafts(x, link.id, LEE, 'Six.');
    const env = await onItsOwn(x);
    const running = await d.asProcess({ ...env, XINU_FAULT: `${point}:1` });
    await tapSend(d, card);
    assert.equal((await running.ended).signal, 'SIGKILL');
    assert.equal(api.taken.length, went);

    const before = api.count('getUpdates');
    await d.asProcess(env);
    await until('it reads again', () => api.count('getUpdates') > before, 60_000);
    // An equal text in the chat would be no evidence, so the owner is asked.
    await draftOnPhone(d, card.cardId, 'that nobody knows', (state) => state === 'sending');
    assert.equal(api.taken.length, went);
  });

test('tg.service_delete_kill: killed right after the line of the ledger, the next start takes the message out, though the service never says it again', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const { bot, connection } = link;
  const gone = await hears(x, link, LEE, 'Canary that goes.');
  await hears(x, link, LEE, 'The one that stays.');
  const env = await onItsOwn(x);
  const running = await d.asProcess({ ...env, XINU_FAULT: 'after_ledger_append:1' });
  const n = api.delete(bot, connection, LEE, gone);
  assert.equal((await running.ended).signal, 'SIGKILL');
  assert.deepEqual(texts(d), ['Canary that goes.', 'The one that stays.']);
  const ledger = readFileSync(join(dataDir(d.root).root, 'ledger', 'revocations.jsonl'), 'utf8');
  assert.ok(ledger.includes(`tgd:${link.id}:${n}`));

  api.forget(bot);
  const before = api.count('getUpdates');
  const next = await d.asProcess(env);
  await until('it reads again', () => api.count('getUpdates') > before, 60_000);
  next.child.kill('SIGKILL');
  await next.ended;
  assert.deepEqual(texts(d), ['The one that stays.']);
  assert.deepEqual(
    d.rows("SELECT rowid FROM telegram_messages_fts WHERE telegram_messages_fts MATCH 'canary'"),
    [],
  );
});

test('tg.poll_kill: killed with the answer of the service in its hands, the next one keeps each message once and in order', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const { bot, connection } = link;
  const env = await onItsOwn(x);
  let running = await d.asProcess(env);
  let n = 0;
  for (const times of [3, 60, 150]) {
    await until('it asks', () => api.isQuiet(bot), 60_000);
    for (let k = 0; k < times; k += 1) api.write(bot, { chat: LEE, connection, text: `Number ${n++}` });
    // The first question of these is answered by now, and it is at work on what came.
    running.child.kill('SIGKILL');
    await running.ended;
    running = await d.asProcess(env);
  }
  await until('it has them all', () => api.isQuiet(bot), 60_000);
  running.child.kill('SIGKILL');
  await running.ended;
  assert.deepEqual(
    texts(d),
    Array.from({ length: n }, (_, k) => `Number ${k}`),
  );
});

test('tg.older_copy: a database from before a deletion is put back, and the ledger takes the message out again', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const gone = await hears(x, link, LEE, 'Canary that goes.');
  await hears(x, link, LEE, 'The one that stays.');
  await d.stop();
  const { database } = dataDir(d.root);
  const older = join(dirname(d.root), 'older.sqlite');
  copyFileSync(database, older);

  const again = { root: d.root, secrets: Object.fromEntries(d.mac.secrets) };
  const y = await telegramDesk(t, again, x);
  api.delete(link.bot, link.connection, LEE, gone);
  await quiet(y, link.bot);
  assert.deepEqual(texts(y.d), ['The one that stays.']);
  await y.d.stop();
  for (const end of ['-wal', '-shm']) rmSync(`${database}${end}`, { force: true });
  copyFileSync(older, database);
  api.forget(link.bot);
  const z = await telegramDesk(t, again, x);
  assert.deepEqual(texts(z.d), ['The one that stays.']);
});

test('tg.two_daemons: a second one with the same token is told to take another bot, and the first one goes on', async (t) => {
  const x = await telegramDesk(t);
  await x.d.thread();
  const link = await connectTelegram(x);
  const y = await telegramDesk(t, {}, x);
  const { id } = await y.phone.add('telegram', 'personal');
  assert.equal((await pasteToken(y, id, link.bot.token)).step?.n, 6);
  await allow(y, id);
  assert.equal((await look(y, id)).step?.n, 7);
  // It asks, which ends the question of the first one. That asks again a moment later, and ends this one for good.
  const before = x.api.count('getUpdates');
  await x.d.waited(3100);
  await until('the first one asks again', () => x.api.count('getUpdates') > before);
  await until('it is told', () => x.api.isQuiet(link.bot));
  await hears(x, link, LEE, 'Still here.');
  assert.match((await look(y, id)).missing ?? '', /^Another program is using this bot's token/);
  assert.deepEqual([texts(x.d), texts(y.d), notices(x.d)], [['Still here.'], [], []]);
});
