import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SETUP_WORDS, setupKey } from '../../src/policy/telegram-items.ts';
import { dataDir } from '../../src/store/datadir.ts';
import {
  KIM,
  LEE,
  SAM,
  type TelegramDesk,
  allow,
  connectTelegram,
  drafts,
  finish,
  given,
  hears,
  idOf,
  look,
  notices,
  pasteToken,
  quiet,
  reads,
  says,
  shows,
  signs,
  startOf,
  telegramDesk,
  texts,
  toLink,
} from '../support/fake-telegram/desk.ts';
import { textOf } from '../support/loop-lab.ts';
import { tapSend } from '../support/mail-daemon.ts';
import { UNDO_MS } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';

/** All that the daemon has written down, in whatever form, for a word that must be nowhere in it. */
const everything = ({ d }: TelegramDesk): string => {
  const { root } = dataDir(d.root);
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  const all = files.map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'));
  assert.ok(all.join('').length > 10_000, 'the files of the daemon are read');
  return [...all, ...d.lines].join('\n');
};

test('tg.token_check: each setting that is missing has its sentence, and nothing is read before the owner has signed', async (t) => {
  const x = await telegramDesk(t);
  const { api } = x;
  const { id } = await x.phone.add('telegram', 'personal');
  const bot = api.bot({ mayBeConnected: false, mayJoinGroups: true, webhook: 'https://example.com/hook' });
  const nobodys = `1${bot.token}`;
  assert.match((await pasteToken(x, id, nobodys)).missing ?? '', /^Telegram does not know this token/);
  await x.phone.enter(id, 'token', 'no token at all / ../getMe');
  const asked = api.asked.length;
  assert.match((await look(x, id)).missing ?? '', /^Telegram does not know this token/);
  assert.equal(api.asked.length, asked, 'what is no token becomes no address');

  await x.phone.enter(id, 'token', bot.token);
  assert.equal((await look(x, id)).missing, 'Turn on Secretary Mode for the bot.');
  bot.mayBeConnected = true;
  assert.equal((await look(x, id)).missing, 'Turn off joining groups for the bot.');
  bot.mayJoinGroups = false;
  const taken = await look(x, id);
  assert.match(taken.missing ?? '', /^Another program is using this bot's token/);
  assert.equal(taken.step?.n, 4, 'only another token helps, so it is asked for');
  assert.equal(bot.webhook, 'https://example.com/hook', 'it is left as it is');
  bot.webhook = '';
  assert.deepEqual(await look(x, id), { status: 'step', step: { guide: 'telegram_bot', n: 6, of: 8 } });
  assert.equal((await look(x, id)).step?.n, 6);
  assert.deepEqual(new Set(api.asked.map((q) => q.method)), new Set(['getMe', 'getWebhookInfo']));
  // The sheet says all of it in words, and which connection it is for.
  const { pending } = (await x.d.phone.call('GET', '/policy')) as unknown as { pending: { diff: string }[] };
  const [asks, ...others] = pending;
  assert.deepEqual(others, []);
  assert.ok(asks?.diff.includes(SETUP_WORDS) === true, asks?.diff);
  assert.match(asks.diff, /This is for the Telegram connection ".+" in Personal\./);
  await allow(x, id);
  const signed = await x.phone.view(id);
  assert.deepEqual([signed?.step?.n, signed?.next, signed?.pendingId], [6, 'signature', undefined]);
  assert.equal((await look(x, id)).step?.n, 7);
  const [, secret = ''] = bot.token.split(':');
  assert.ok(!everything(x).includes(secret), 'the token stands in a row or in the log');
});

test('tg.owner_link: only the link that is open now fixes who the owner is, and only once', async (t) => {
  const x = await telegramDesk(t);
  const { api } = x;
  const bot = api.bot();
  const { id, link } = await toLink(x, bot);
  assert.equal((await look(x, id)).missing, 'Nobody has pressed Start yet.');
  api.toBot(bot, KIM, '/start');
  api.toBot(bot, KIM, '/start something');
  api.toBot(bot, KIM, 'canary-kim');
  await quiet(x, bot);
  assert.equal((await look(x, id)).missing, 'Nobody has pressed Start yet.');
  api.toBot(bot, SAM, startOf(link));
  await quiet(x, bot);
  assert.equal((await look(x, id)).found, 'That was Sam Acorn.');
  // It was used.
  api.toBot(bot, KIM, startOf(link));
  await quiet(x, bot);
  assert.equal((await look(x, id)).found, 'That was Sam Acorn.');
  assert.ok(!everything(x).includes('canary-kim'));
});

test('tg.link_ends: after ten minutes the link is worth nothing, and the sheet has a new one', async (t) => {
  const x = await telegramDesk(t);
  const { api, d } = x;
  const bot = api.bot();
  const { id, link } = await toLink(x, bot);
  d.later(11 * 60_000);
  api.toBot(bot, SAM, startOf(link));
  await quiet(x, bot);
  const { step, url: again = '' } = await look(x, id);
  assert.equal(step?.n, 7, 'the button stands there once more');
  assert.notEqual(startOf(again), startOf(link));
  api.toBot(bot, SAM, startOf(again));
  await quiet(x, bot);
  assert.equal((await look(x, id)).found, 'That was Sam Acorn.');
});

for (const order of ['before the link', 'after the link'] as const)
  test(`tg.two_candidates: somebody else connects the bot ${order}, and of them nothing is kept`, async (t) => {
    const x = await telegramDesk(t);
    const { api, d } = x;
    await d.thread();
    const bot = api.bot();
    const other = { ...KIM, last_name: 'Canary-name' };
    const stranger = { ...LEE, first_name: 'Canary-title' };
    const theirs = (): void => {
      const connection = api.connect(bot, other);
      api.write(bot, { chat: stranger, connection, text: 'Canary-text' });
    };
    const { id, link } = await toLink(x, bot);
    if (order === 'before the link') theirs();
    // The owner's own connection may be there before their link is opened.
    if (order === 'before the link') api.connect(bot, SAM);
    await quiet(x, bot);
    api.toBot(bot, SAM, startOf(link));
    if (order === 'after the link') {
      theirs();
      api.connect(bot, SAM);
    }
    await finish(x, id);
    await quiet(x, bot);
    theirs();
    theirs();
    await quiet(x, bot);
    await hears(x, { bot, id, connection: `con-${SAM.id}` }, LEE, 'Hello Sam.');
    assert.deepEqual(texts(d), ['Hello Sam.']);
    assert.doesNotMatch(everything(x), /canary/i);
    assert.deepEqual(
      notices(d).map((n) => n.text),
      ['Someone else tried to connect your bot. Xinu Bot ignored them.'],
      'the owner hears of it once',
    );
  });

test('tg.flow_cases: more rights than it needs stop it until they are gone, and a bot that serves already is refused', async (t) => {
  const x = await telegramDesk(t);
  const { api, d } = x;
  await d.thread();
  const bot = api.bot();
  const { id, link } = await toLink(x, bot);
  api.toBot(bot, SAM, startOf(link));
  const connection = api.connect(bot, SAM, { rights: ['can_reply', 'can_read_messages'] });
  await quiet(x, bot);
  const tooMany = /^Telegram gave the bot more rights than Xinu Bot needs/;
  assert.match((await look(x, id)).missing ?? '', tooMany);
  api.connect(bot, SAM);
  await finish(x, id);
  await quiet(x, bot);
  const linked = { bot, id, connection };
  await hears(x, linked, LEE, 'The first.');

  const second = await x.phone.add('telegram', 'personal');
  assert.match(
    (await pasteToken(x, second.id, bot.token)).missing ?? '',
    /^This bot serves another connection/,
  );

  // Later the owner gives more: tools stop, and it goes on listening.
  api.connect(bot, SAM, { rights: ['can_reply', 'can_delete_sent_messages'] });
  await quiet(x, bot);
  await shows(x, id, 'that it needs the owner', (v) => v?.reason === 'setup_incomplete');
  assert.match(notices(d).at(-1)?.text ?? '', tooMany);
  await hears(x, linked, LEE, 'The second.');
  assert.deepEqual(texts(d), ['The first.', 'The second.']);
  // Work that needs it waits for the owner, and nothing is given to it meanwhile.
  x.next.push(reads('history', { account: id, chat: idOf(LEE) }), says('Read.'));
  assert.equal(await d.ask(await d.thread(), 'What is new?'), 'needs_owner');
  assert.doesNotMatch(d.script.seen.map(textOf).join('\n'), /The second/);
  api.connect(bot, SAM);
  await quiet(x, bot);
  await shows(x, id, 'that it works again', (v) => v?.words === 'working');
  await until('what waited has gone on', () => x.next.length === 0);
  await hears(x, linked, LEE, 'The third.');
  assert.match(await given(x, 'history', { account: id, chat: idOf(LEE) }), /The second/);
});

test('tg.two_devices: two devices at the same step show the same link, which works', async (t) => {
  const x = await telegramDesk(t);
  const { api } = x;
  const bot = api.bot();
  const { id } = await x.phone.add('telegram', 'personal');
  await pasteToken(x, id, bot.token);
  await allow(x, id);
  const [one, two] = await Promise.all([look(x, id), look(x, id)]);
  const links = [one.url, two.url].filter((url) => url !== undefined);
  assert.ok(links.length > 0 && new Set(links).size === 1, links.join(' '));
  api.toBot(bot, SAM, startOf(links[0] ?? ''));
  await quiet(x, bot);
  assert.equal((await look(x, id)).found, 'That was Sam Acorn.');
});

test('tg.replace_bot: with the token of another bot the sheet gives its link, and the connection goes on with that bot', async (t) => {
  const x = await telegramDesk(t);
  const { api, d } = x;
  const link = await connectTelegram(x);
  const { id } = link;
  await hears(x, link, LEE, 'To the first bot.');
  const bot = api.bot();
  await x.phone.enter(id, 'token', bot.token);
  let url: string | undefined;
  for (let n = 0; n < 4 && url === undefined; n += 1)
    // The first look finds out that it is another bot, and says that something is still to be done.
    url = await look(x, id).then(
      (said) => said.url,
      () => undefined,
    );
  assert.ok(url?.startsWith(`https://t.me/${bot.username}?start=`) === true, `no link: ${url}`);
  // Until then the first one goes on.
  await hears(x, link, LEE, 'Still to the first bot.');
  api.toBot(bot, SAM, startOf(url ?? ''));
  await quiet(x, bot);
  const connection = api.connect(bot, SAM, { id: 'con-second' });
  await finish(x, id);
  await hears(x, { bot, id, connection }, LEE, 'To the second bot.');
  assert.deepEqual(texts(d), ['To the first bot.', 'Still to the first bot.', 'To the second bot.']);
  const card = await drafts(x, id, LEE, 'Got it.');
  assert.equal(card.recipients[0]?.name, 'Lee Moss', 'the card says who it goes to');
  await tapSend(d, card);
  await d.waited(UNDO_MS + 500);
  await until('it has gone', () => api.taken.length === 1);
  assert.equal(api.taken[0]?.['business_connection_id'], connection);
});

test('tg.remove: with the connection goes all that was kept of it, and what was signed', async (t) => {
  const x = await telegramDesk(t);
  const { d } = x;
  const link = await connectTelegram(x);
  await hears(x, link, LEE, 'Canary of the chat.');
  assert.equal(
    d.rows("SELECT 1 FROM policy_items WHERE key GLOB 'telegram.*' AND state = 'in_force'").length,
    1,
  );
  await d.phone.change('DELETE', `/accounts/${link.id}`);
  await shows(x, link.id, 'that it is gone', (v) => v === undefined);
  assert.deepEqual(texts(d), []);
  assert.deepEqual(
    d.rows("SELECT rowid FROM telegram_messages_fts WHERE telegram_messages_fts MATCH 'canary'"),
    [],
  );
  assert.deepEqual(d.rows('SELECT stream FROM cursors WHERE account_id = ?', link.id), []);
  assert.deepEqual(
    d.rows("SELECT 1 FROM policy_items WHERE key GLOB 'telegram.*' AND state = 'in_force'"),
    [],
  );
  const asked = x.api.count('getUpdates');
  await d.waited(10 * 60_000);
  assert.equal(x.api.count('getUpdates'), asked, 'nothing is asked for it any more');
});

test('tg.setup_taken_back: once the owner takes back what they signed nothing is asked any more', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const { bot, id, connection } = await connectTelegram(x);
  const diff = await signs(x, { kind: 'thing_setting', key: setupKey(id), value: null });
  assert.match(diff, /Nothing more is read from the Telegram connection/);
  api.write(bot, { chat: LEE, connection, text: 'Canary.' });
  await d.waited(10 * 60_000);
  assert.deepEqual(texts(d), []);
  assert.equal(api.isQuiet(bot), false, 'it went on asking');
});
