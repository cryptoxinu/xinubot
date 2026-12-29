import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { METHODS } from '../../src/connectors/telegram/bot/methods.ts';
import { chatRef } from '../../src/connectors/telegram/bot/store.ts';
import type { JsonObject } from '@xinu/proto';
import { dataDir } from '../../src/store/datadir.ts';
import { type Watch, findSource } from '../../src/scheduler/triggers/port.ts';
import { automation } from '../support/automations.ts';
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
  toLink,
} from '../support/fake-telegram/desk.ts';
import { tapSend } from '../support/mail-daemon.ts';
import { UNDO_MS } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';

const history = (x: TelegramDesk, account: string, chat: { id: number }): Promise<string> =>
  given(x, 'history', { account, chat: String(chat.id) });

test('tg.watch: a filter reads the same words as the bot, also when it checks again', async (t) => {
  const x = await telegramDesk(t);
  const link = await connectTelegram(x);
  const { store } = x.d;
  const source = findSource('message:telegram') ?? assert.fail('no Telegram source');
  const watch = (value: string): Watch => {
    const a = automation({
      trigger: { kind: 'message', account: link.id, filter: [{ field: 'text', op: 'contains', value }] },
    });
    return { bot: 'primary', slug: a.slug, member: 0, trigger: a.trigger, space: 'personal', a };
  };
  const [plain, hidden] = [watch('Bring the key'), watch('482913')];
  const state = store.readTx((r) => source.begin?.(r, plain) ?? null);
  const id = await hears(x, link, LEE, 'Bring the key.');
  // A row from before the current mask. New messages are also masked when they arrive.
  store.tx((tx) =>
    tx
      .prepare(
        'UPDATE telegram_messages SET text = ? WHERE account_id = ? AND chat_id = ? AND message_id = ?',
      )
      .run(['Your login code is 482913. Bring the key.', link.id, idOf(LEE), String(id)]),
  );
  assert.match(String(texts(x.d)[0]), /482913/);
  const poll = async (w: Watch) =>
    (await source.poll(w, state, new AbortController().signal)).firings.map((f) => f.key);
  const keys = await poll(plain);
  assert.equal(keys.length, 1);
  const check = (w: Watch) => store.readTx((r) => source.recheck?.(r, w, keys, 'delivery')?.keys);
  assert.deepEqual(check(plain), keys);
  assert.deepEqual([await poll(hidden), check(hidden)], [[], []]);
});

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
  // A deletion from another connection writes nothing.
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

test('tg.away_at_start: after a day away nothing of what is kept is read or answered, until the service has answered once', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  await hears(x, link, LEE, 'Canary of Lee.');
  await d.stop();
  api.isDown = true;
  const y = await telegramDesk(
    t,
    { root: d.root, secrets: Object.fromEntries(d.mac.secrets), clockOff: 25 * HOUR },
    x,
  );
  await y.d.thread();
  const all = async (): Promise<string> =>
    [
      await given(y, 'chats', {}),
      await given(y, 'search', { query: 'canary' }),
      await history(y, link.id, LEE),
    ].join();
  assert.doesNotMatch(await all(), /Canary of Lee|Lee Moss/);
  assert.deepEqual(notices(y.d), []);

  api.isDown = false;
  await y.d.waited(61_000);
  await hears(y, link, KIM, 'Good morning.', { at: y.d.host.clock.now() });
  assert.doesNotMatch(await all(), /Canary of Lee|Lee Moss/);
  assert.equal(notices(y.d).length, 1);
});

test('tg.leave_waits: told to wait it leaves the group later, and says so only when it has', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  await d.thread();
  const { bot } = await connectTelegram(x);
  api.thenRefuses.set('leaveChat', [refuses(429, 'Too Many Requests', { retry_after: 47 })]);
  const before = d.due();
  const isWait = (at: number): boolean => {
    const left = at - d.host.clock.elapsed();
    return !before.includes(at) && left > 45_000 && left <= 47_000;
  };
  api.add(bot, { id: -1_000_001, title: 'The crew' });
  // That it was asked is not enough: time that passes before the bot waits is not of its wait.
  await until('it waits', () => d.due().some(isWait));
  await d.waited(40_000);
  assert.deepEqual([notices(d), api.count('leaveChat')], [[], 1]);
  await d.waited(8000);
  await quiet(x, bot);
  assert.equal(api.count('leaveChat'), 2);
  assert.deepEqual(
    notices(d).map((n) => n.text),
    ['Your bot was added to “The crew”. Xinu Bot left it.'],
  );
});

test('tg.forget_chat: a chat that the owner forgets is in no list, no answer and no search any more, and begins anew when it writes', async (t) => {
  const x = await telegramDesk(t);
  const { d } = x;
  const link = await connectTelegram(x);
  await hears(x, link, LEE, 'Canary of Lee about the harbor.');
  await hears(x, link, KIM, 'Canary of Kim.');
  const refs = [d.store.readTx((r) => chatRef(r, link.id, idOf(LEE)))];
  const shown = await d.phone.call('GET', `/memory/search?places=1&refs=${refs.join()}`);
  assert.match(JSON.stringify(shown), /The Telegram chat with Lee Moss/);
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length > 0);
  const titles = d.rows('SELECT chat_title FROM telegram_messages').map((r) => r['chat_title']);
  assert.deepEqual(titles, ['Kim Reed']);
  assert.doesNotMatch(await given(x, 'chats', {}), /Lee Moss/);
  assert.doesNotMatch(await given(x, 'search', { query: 'canary' }), /harbor|Lee Moss/);
  assert.match(await history(x, link.id, LEE), /not_found|no such chat/);
  await hears(x, link, LEE, 'Hello again.');
  const again = await history(x, link.id, LEE);
  assert.match(again, /Hello again/);
  assert.doesNotMatch(again, /harbor/);
});

test('tg.retention: a message of day 91 goes by itself, and one of today stays', async (t) => {
  const x = await telegramDesk(t);
  const link = await connectTelegram(x);
  await hears(x, link, LEE, 'Of old.', { at: Date.now() - 91 * 24 * HOUR });
  await hears(x, link, LEE, 'Of late.');
  await x.d.waited(61_000);
  await until('day 91 is gone', () => texts(x.d).length === 1);
  assert.deepEqual(texts(x.d), ['Of late.']);
});

test('tg.tidy: what was signed for an account that is gone is cleared once, and not again the next day', async (t) => {
  const x = await telegramDesk(t);
  const { d } = x;
  const { id } = await toLink(x, x.api.bot());
  d.store.tx((tx) => tx.prepare('DELETE FROM accounts WHERE id = ?').run([id]));
  const ran = (): unknown =>
    d.rows("SELECT last_run_at FROM system_jobs WHERE name = 'telegram.tidy'")[0]?.['last_run_at'];
  const night = async (): Promise<unknown> => {
    const before = ran();
    d.store.tx((tx) =>
      tx.prepare("UPDATE system_jobs SET next_due_at = 0 WHERE name = 'telegram.tidy'").run([]),
    );
    await d.waited(2 * 60_000);
    await until('the night is over', () => ran() !== before);
    return [
      d.rows("SELECT * FROM policy_items WHERE key GLOB 'telegram.*' ORDER BY id"),
      d.rows("SELECT * FROM host_rules WHERE key GLOB 'telegram.*'"),
      d.rows('SELECT id, state FROM proposals ORDER BY id'),
    ];
  };
  await night();
  const left = "SELECT 1 FROM policy_items WHERE key GLOB 'telegram.*' AND state = 'in_force'";
  assert.deepEqual(d.rows(left), []);
  // Xinu Host has heard of it since.
  d.store.tx((tx) => tx.prepare("UPDATE host_rules SET told = 1 WHERE key GLOB 'telegram.*'").run([]));
  const first = await night();
  assert.match(JSON.stringify(first), /"told":1/);
  assert.deepEqual(await night(), first);
});

test('tg.search_ten: a search without a chat goes through the ten newest chats of all accounts together', async (t) => {
  const x = await telegramDesk(t);
  const links = [
    await connectTelegram(x),
    await connectTelegram(x, 'personal', { id: 5_000_002, first_name: 'Sam', last_name: 'Two' }),
  ];
  const begin = Date.now() - HOUR;
  for (let n = 0; n < 14; n += 1) {
    const link = links[n % 2] ?? assert.fail();
    const chat = { id: 7_200_000 + n, first_name: `Friend ${n}` };
    await hears(x, link, chat, 'About the garden.', { at: begin + n * 60_000 });
  }
  const told = await given(x, 'search', { query: 'garden', limit: 50 });
  const found = new Set([...told.matchAll(/Friend (\d+)/g)].map((m) => Number(m[1])));
  assert.deepEqual(
    [...found].sort((a, b) => a - b),
    Array.from({ length: 10 }, (_, n) => n + 4),
  );
});

test('tg.long_signs: a message is cut by the characters that people see, and never within one', async (t) => {
  const x = await telegramDesk(t);
  const link = await connectTelegram(x);
  const family = '👨‍👩‍👧';
  await hears(x, link, LEE, family.repeat(3000));
  const whole = await history(x, link.id, LEE);
  assert.ok(whole.includes(family.repeat(3000)));
  assert.doesNotMatch(whole, /cut\\*":\s*true/);
  await hears(x, link, KIM, `${'é'.normalize('NFD').repeat(4001)}`);
  const cut = await history(x, link.id, KIM);
  assert.match(cut, /cut\\*":\s*true/);
  assert.equal(cut.normalize('NFD').split('\u0301').length - 1, 4000);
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
