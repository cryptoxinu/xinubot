import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { messagesIn } from '../../src/connectors/telegram/bot/store.ts';
import type { PurgeCard } from '../../src/memory/purge/purger.ts';
import { type Watch, findSource } from '../../src/scheduler/triggers/port.ts';
import { item } from '../support/capture-lab.ts';
import {
  KIM,
  LEE,
  type TelegramDesk,
  connectTelegram,
  given,
  hears,
  idOf,
  notices,
  quiet,
  telegramDesk,
  texts,
} from '../support/fake-telegram/desk.ts';
import { until } from '../support/model-lab.ts';

/** What the owner is shown before they delete these for good. */
const shown = async ({ d }: TelegramDesk, refs: string[]): Promise<PurgeCard> =>
  (await d.phone.call('GET', `/memory/search?places=1&refs=${refs.join()}`)) as unknown as PurgeCard;
async function purges({ d }: TelegramDesk, refs: string[]): Promise<void> {
  const done = (): number => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length;
  const before = done();
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the purge', () => done() > before);
}
const mirrored = ({ d }: TelegramDesk, word: string): number =>
  d.rows('SELECT rowid FROM telegram_messages_fts WHERE telegram_messages_fts MATCH ?', word).length;

test('tg.purge: a fact that goes for good shows the messages that say the same, and with them go their words and the mirror', async (t) => {
  const x = await telegramDesk(t, { background: true });
  const link = await connectTelegram(x);
  await hears(x, link, LEE, 'Remember: The spare key lies below the blue flower pot. See you!');
  await hears(x, link, LEE, 'See you on Friday.');
  x.kept.push(item({ subject: 'the spare key', predicate: 'place', value: 'below the blue flower pot' }));
  const text = 'The spare key lies below the blue flower pot.';
  const added = await x.d.phone.change('POST', '/memory/facts', {
    ...{ space: 'personal', bot: 'primary', text, to: 'all' },
  });
  assert.equal(added['status'], 'applied', JSON.stringify(added));
  const fact = typeof added['id'] === 'string' ? added['id'] : assert.fail('it has no id');
  const card = await shown(x, [fact]);
  const same = card.places.filter((p) => p.ref.startsWith('tgm:'));
  assert.deepEqual(
    same.map((p) => /flower pot/.test(p.preview)),
    [true],
    JSON.stringify(card),
  );
  await purges(x, [fact, ...same.map((p) => p.ref)]);
  assert.deepEqual(texts(x.d), ['', 'See you on Friday.']);
  assert.deepEqual([mirrored(x, 'flower'), mirrored(x, 'friday')], [0, 1]);
  assert.doesNotMatch(await given(x, 'search', { query: 'spare key' }), /flower/);
});

test('tg.purge_edit: a purged message that its writer changes afterwards stays purged, for the owner and for work that waits', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const { bot, id: account, connection } = link;
  const lee = await hears(x, link, LEE, 'Canary at the harbor.');
  const kim = await hears(x, link, KIM, 'The lamp is green.');
  const [row] = d.rows("SELECT seq FROM telegram_messages WHERE text LIKE 'Canary%'");
  await purges(x, [`tgm:${String(row?.['seq'])}`]);
  api.edit(bot, lee, { chat: LEE, connection, text: 'Canary at the station.' });
  await quiet(x, bot);
  assert.deepEqual(texts(d), ['', 'The lamp is green.']);
  assert.equal(mirrored(x, 'canary'), 0);
  assert.doesNotMatch(await given(x, 'search', { query: 'canary' }), /station|harbor/);

  // This is asked before the work that a message starts, and again before its result goes out.
  const filter = [{ field: 'direct', op: 'equals', value: 'true' }];
  const trigger = { kind: 'message', account, filter };
  const watch = { bot: 'primary', slug: 'lee', space: 'personal', member: 0, trigger } as unknown as Watch;
  const keys = [`telegram:${account}:${idOf(LEE)}:${lee}`, `telegram:${account}:${idOf(KIM)}:${kim}`];
  const still = d.store.readTx((r) => findSource('message:telegram')?.recheck?.(r, watch, keys, 'start'));
  assert.deepEqual(still?.keys, keys.slice(1));

  // The chat has nothing else, so it is none that can be read until its other side writes again.
  assert.match(await given(x, 'history', { account, chat: idOf(LEE) }), /not_found|no such chat/);
  await hears(x, link, LEE, 'Hello again.');
  const history = await given(x, 'history', { account, chat: idOf(LEE) });
  assert.match(history, /Hello again/);
  assert.doesNotMatch(history, /station|harbor/);
  const kept = d.store.readTx((r) => messagesIn(r, account, idOf(LEE), { before: null, limit: 9 }));
  assert.deepEqual(
    kept.map((m) => m.text),
    ['Hello again.'],
    'and no empty message beside it',
  );
});

test('tg.purge_restore: an older set has the words again, the ledger takes them out, and a later edit brings none back', async (t) => {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const { bot, connection } = link;
  const lee = await hears(x, link, LEE, 'Canary at the harbor.');
  const [row] = d.rows('SELECT seq, sender, chat_title, text FROM telegram_messages');
  const seq = Number(row?.['seq']);
  const words = ['sender', 'chat_title', 'text'].map((c) => String(row?.[c]));
  await purges(x, [`tgm:${seq}`]);
  const purger = d.host.port('purger');
  const [line] = purger.entries();
  assert.ok(line?.kind === 'purge');

  // As the older set has it: the message with its words, and no trace of the purge.
  d.store.tx((tx) => {
    tx.prepare('DELETE FROM tombstones WHERE id = ?').run([line.tombstoneId]);
    tx.prepare('DELETE FROM memory_audit WHERE target = ?').run([line.tombstoneId]);
    tx.prepare(
      'UPDATE telegram_messages SET sender = ?, chat_title = ?, text = ?, purged = 0 WHERE seq = ?',
    ).run([...words, seq]);
    tx.prepare('INSERT INTO telegram_messages_fts (rowid, sender, chat_title, text) VALUES (?, ?, ?, ?)').run(
      [seq, ...words],
    );
  });
  assert.deepEqual([texts(d), mirrored(x, 'canary')], [['Canary at the harbor.'], 1]);
  await purger.reapply(line);
  assert.deepEqual([texts(d), mirrored(x, 'canary')], [[''], 0]);

  api.edit(bot, lee, { chat: LEE, connection, text: 'Canary at the station.' });
  await quiet(x, bot);
  assert.deepEqual([texts(d), mirrored(x, 'canary')], [[''], 0]);
  assert.doesNotMatch(await given(x, 'search', { query: 'canary' }), /station|harbor/);
});

test('tg.purge: with a person goes the chat with them, which the owner is shown before', async (t) => {
  const x = await telegramDesk(t);
  const { d } = x;
  const link = await connectTelegram(x);
  await hears(x, link, LEE, 'Canary of Lee.');
  await hears(x, link, KIM, 'Canary of Kim.');
  const person = d.store.tx((tx) =>
    d.host
      .port('people')
      .ensure(tx, { space: 'personal' }, { kind: 'text_chat', value: String(LEE.id) }, 'Lee Moss', 'owner'),
  );
  const ref = person?.entityId ?? assert.fail('nobody');
  // Something is kept from this phone, so each kind of thing is asked for whom it is.
  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  const elsewhere = await d.thread();
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([other.id, elsewhere]));
  const { items } = await shown(x, [ref]);
  const chat = items.find((i) => i.ref.startsWith('tgc:'));
  assert.deepEqual([chat?.title, chat?.goesWith], ['The Telegram chat with Lee Moss', true]);
  assert.ok(!JSON.stringify(items).includes('Kim'));
  await purges(x, [ref]);
  assert.deepEqual(texts(d), ['Canary of Kim.']);
  assert.deepEqual([mirrored(x, 'lee'), mirrored(x, 'kim')], [0, 1]);
  assert.doesNotMatch(await given(x, 'chats', {}), /Lee Moss/);
});

test('tg.purge: all that came from the connection goes, and what is written afterwards is heard', async (t) => {
  const x = await telegramDesk(t);
  const { d } = x;
  const link = await connectTelegram(x);
  const other = await connectTelegram(x, 'personal', KIM);
  await hears(x, link, LEE, 'Canary of Lee.');
  await hears(x, other, LEE, 'To the other one.');
  assert.match(await given(x, 'search', { query: 'canary' }), /Canary of Lee/);
  await purges(x, [`from:${link.id}`]);
  assert.deepEqual(
    texts(d).filter((text) => text !== ''),
    ['To the other one.'],
  );
  assert.equal(mirrored(x, 'canary'), 0);
  assert.deepEqual(d.rows("SELECT id FROM messages WHERE blocks LIKE '%Canary of Lee%'"), []);
  await hears(x, link, LEE, 'After that.');
  assert.match(await given(x, 'search', { query: 'after' }), /After that/);
  assert.deepEqual(notices(d), [], 'nobody is told of a day that was missed');
});
