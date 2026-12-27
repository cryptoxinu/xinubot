import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { METHODS } from '../../src/connectors/telegram/bot/methods.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { refuses } from '../support/fake-telegram/bot-api.ts';
import {
  HOUR,
  KIM,
  LEE,
  SAM,
  type TelegramDesk,
  cardOf,
  connectTelegram,
  drafts,
  given,
  hears,
  idOf,
  notices,
  passes,
  quiet,
  shows,
  signs,
  telegramDesk,
  texts,
} from '../support/fake-telegram/desk.ts';
import { tapSend } from '../support/mail-daemon.ts';
import { UNDO_MS } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';

const history = (x: TelegramDesk, account: string, chat: { id: number }): Promise<string> =>
  given(x, 'history', { account, chat: String(chat.id) });

test('tg.gap: after a day offline the owner hears it once, and only the chat that writes is read again, until they keep the rest', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  await d.thread();
  const link = await connectTelegram(x);
  await hears(x, link, LEE, 'Canary of Lee.');
  await hears(x, link, KIM, 'Canary of Kim.');
  d.later(25 * HOUR);
  await hears(x, link, LEE, 'Back again.', { at: d.host.clock.now() });
  const [told, ...more] = notices(d);
  assert.deepEqual([more, told?.code], [[], 'telegram_set_aside']);
  assert.match(
    told?.text ?? '',
    /^Xinu Bot was offline for 25 hours\..*Open Telegram to see what arrived\.$/,
  );
  assert.match(await history(x, link.id, LEE), /Canary of Lee/);
  const chats = await given(x, 'chats', {});
  assert.match(chats, /Lee Moss/);
  assert.doesNotMatch(chats, /Kim Reed/);
  assert.doesNotMatch(await given(x, 'search', { query: 'canary' }), /Canary of Kim/);
  assert.match(await history(x, link.id, KIM), /not_found|no such chat/);

  await d.phone.answer(told?.id ?? '', { action: 'other' });
  assert.match(await history(x, link.id, KIM), /Canary of Kim/);
  await passes(x, link, 12);
  assert.equal(notices(d).length, 1);
  assert.ok(api.isQuiet(link.bot));
});

test('tg.pause: while the owner has it paused nothing is asked, and what comes then moves no place', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const place = (): unknown =>
    d.rows("SELECT position FROM cursors WHERE stream = 'telegram.updates'")[0]?.['position'];
  const before = place();
  await d.phone.change('POST', `/accounts/${link.id}/pause`);
  const asked = api.count('getUpdates');
  api.write(link.bot, { chat: LEE, connection: link.connection, text: 'While it rests.' });
  await d.waited(10 * 60_000);
  assert.deepEqual([texts(d), place(), api.count('getUpdates')], [[], before, asked]);
  await signs(x, { kind: 'thing_setting', key: `connection.${link.id}.paused`, value: false });
  await until('it is there', () => texts(d).length === 1);
  await quiet(x, link.bot);
  assert.deepEqual(texts(d), ['While it rests.']);
});

test('tg.conflict: a second program with the same token stops it, and the owner is told what to do', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  await d.thread();
  const link = await connectTelegram(x);
  // One conflict is what is left of a daemon that has just ended.
  api.conflict(link.bot);
  await d.waited(3100);
  await quiet(x, link.bot);
  assert.deepEqual(notices(d), []);
  // An answer between two of them begins the count anew.
  await passes(x, link, 1);
  api.thenRefuses.set(
    'getUpdates',
    [1, 2].map(() => refuses(409, 'Conflict')),
  );
  api.conflict(link.bot);
  for (const left of [1, 0]) {
    await d.waited(3100);
    await until('it is refused', () => api.thenRefuses.get('getUpdates')?.length === left);
  }
  await until('the owner is told', () => notices(d).length > 0);
  assert.match(notices(d)[0]?.text ?? '', /^Another program is using this bot's token/);
  const asked = api.count('getUpdates');
  await d.waited(60_000);
  assert.equal(notices(d).length, 1);
  assert.equal(api.count('getUpdates'), asked, 'it went on asking');
});

test('tg.service_delete: what is deleted in Telegram goes here too, and the line in the ledger comes first and says nothing', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const { bot, connection } = link;
  const gone = await hears(x, link, LEE, 'Canary that goes.');
  const stays = await hears(x, link, LEE, 'The one that stays.');
  api.edit(bot, stays, { chat: LEE, connection, text: 'It was changed.' });
  const n = api.delete(bot, connection, LEE, gone, 999_999);
  await quiet(x, bot);
  assert.deepEqual(texts(d), ['It was changed.']);
  assert.deepEqual(
    d.rows("SELECT rowid FROM telegram_messages_fts WHERE telegram_messages_fts MATCH 'canary OR stays'"),
    [],
  );
  const ledger = (): string =>
    readFileSync(join(dataDir(d.root).root, 'ledger', 'revocations.jsonl'), 'utf8');
  assert.ok(ledger().includes(`tgd:${link.id}:${n}`));
  assert.doesNotMatch(ledger(), new RegExp(`canary|${idOf(LEE)}`, 'i'));
  // A deletion in a chat of a connection that is not this one, or of what was never here, writes nothing.
  const other = api.delete(bot, 'con-other', LEE, stays);
  await quiet(x, bot);
  assert.deepEqual(texts(d), ['It was changed.']);
  assert.ok(!ledger().includes(`tgd:${link.id}:${other}`));
});

test('tg.scope: another connection, a group, the service itself and the owner’s own notes make no row; codes and links to sign in are masked', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const { bot, connection } = link;
  api.write(bot, { chat: LEE, connection: 'con-other', text: 'Canary of another.' });
  api.write(bot, { chat: { id: 777_000, first_name: 'Telegram' }, connection, text: 'Login code: 48213' });
  api.write(bot, { chat: SAM, connection, text: 'Canary of my notes.' });
  api.write(bot, {
    chat: LEE,
    connection,
    text: 'Canary',
    more: { chat: { id: -55, type: 'group', title: 'x' } },
  });
  api.write(bot, { chat: LEE, from: SAM, connection, text: 'What the owner wrote.' });
  await hears(x, link, LEE, 'Your verification code is 482913.');
  const rows = d.rows('SELECT chat_id, own, sender, labels FROM telegram_messages ORDER BY seq');
  assert.deepEqual(
    rows.map((r) => [r['chat_id'], r['own'], r['sender']]),
    [
      [idOf(LEE), 1, ''],
      [idOf(LEE), 0, 'Lee Moss'],
    ],
  );
  assert.deepEqual(JSON.parse(String(rows[0]?.['labels'])), {
    ...{ spaces: ['personal'], private: true, untrusted: true },
    privateSources: [`${link.id}/${idOf(LEE)}`],
  });
  assert.doesNotMatch(texts(d).join('\n') + (await history(x, link.id, LEE)), /482913|48213|Canary/);
  assert.match(await history(x, link.id, { id: 777_000 }), /not_found|no such chat/);
});

test('tg.connection_changes: an approval of before a new connection sends nothing, and an ended one says so', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  await d.thread();
  const link = await connectTelegram(x);
  const { bot } = link;
  await hears(x, link, LEE, 'Six or seven?');
  const card = await drafts(x, link.id, LEE, 'Six.');
  const { actionId } = await tapSend(d, card);
  // It comes while the send can still be undone.
  bot.connections.delete(link.connection);
  const connection = api.connect(bot, SAM, { id: 'con-new' });
  await quiet(x, bot);
  await d.waited(UNDO_MS + 500);
  const state = (): unknown => d.rows('SELECT state FROM actions WHERE id = ?', actionId)[0]?.['state'];
  await until(
    'it is over',
    () => !['approved', 'pending', 'prepared', 'dispatched'].includes(String(state())),
  );
  assert.deepEqual([state(), api.taken], ['superseded', []]);
  assert.match(notices(d).at(-1)?.text ?? '', /^What your bot may see in Telegram has changed/);

  // The same chat, once it has written again, under the connection of now.
  await shows(x, link.id, 'that it works', (v) => v?.words === 'working');
  await hears(x, { ...link, connection }, LEE, 'Well?');
  const again = await drafts(x, link.id, LEE, 'At six.');
  await tapSend(d, again);
  await d.waited(UNDO_MS + 500);
  await until('it has gone', () => cardOf(d, 'id = ?', again.cardId).state === 'sent');
  assert.deepEqual(
    api.taken.map((m) => [m['business_connection_id'], m['text']]),
    [['con-new', again.text]],
  );

  api.connect(bot, SAM, { id: 'con-new', isEnabled: false });
  await shows(x, link.id, 'that it has ended', (v) => v?.reason === 'revoked');
  assert.match(notices(d).at(-1)?.text ?? '', /^The bot was disconnected in Telegram/);
  api.connect(bot, SAM, { id: 'con-3' });
  await shows(x, link.id, 'that it is back', (v) => v?.words === 'working');
});

test('tg.group_leave: a group is left at once, with a line in the audit log before it, and the owner hears of it once', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  await d.thread();
  const { bot } = await connectTelegram(x);
  const written: number[] = [];
  const said = (): number =>
    d
      .rows("SELECT body FROM audit_log WHERE kind = 'access'")
      .filter((r) => String(r['body']).includes('leave_group')).length;
  api.onAsked = (q) => {
    if (q.method === 'leaveChat') written.push(said());
  };
  api.add(bot, { id: -1_000_001, title: 'The crew' });
  await quiet(x, bot);
  api.add(bot, { id: -1_000_001, title: 'The crew' });
  await quiet(x, bot);
  assert.deepEqual([api.count('leaveChat'), written], [2, [1, 2]]);
  assert.deepEqual(
    notices(d).map((n) => n.text),
    ['Your bot was added to “The crew”. Xinu Bot left it.'],
  );
  api.add(bot, { id: -1_000_002, title: 'Left' }, 'left');
  await quiet(x, bot);
  assert.equal(api.count('leaveChat'), 2);
});

test('tg.status_silent: a thousand messages and what is read of them leave no mark at the service, and cost no model', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const { bot, connection } = link;
  const people = Array.from({ length: 12 }, (_, n) => ({ id: 7_100_000 + n, first_name: `Friend ${n}` }));
  for (let n = 0; n < 1000; n += 1) {
    const chat = people[n % people.length] ?? LEE;
    api.write(bot, { chat, connection, text: `Number ${n} about the garden.` });
  }
  await until('all are kept', () => api.isQuiet(bot), 60_000);
  assert.equal(texts(d).length, 1000);
  assert.equal(d.script.seen.length, 0);
  await given(x, 'search', { query: 'garden', limit: 50 });
  await given(x, 'chats', { limit: 50 });
  await history(x, link.id, people[0] ?? LEE);
  const allowed = new Set<string>(METHODS);
  assert.deepEqual(
    api.asked.filter((q) => !allowed.has(q.method)),
    [],
  );
  for (const method of ['sendMessage', 'leaveChat', 'getFile']) assert.equal(api.count(method), 0, method);
});
