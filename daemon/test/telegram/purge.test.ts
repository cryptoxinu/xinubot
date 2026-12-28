import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { PurgeCard } from '../../src/memory/purge/purger.ts';
import { item } from '../support/capture-lab.ts';
import {
  KIM,
  LEE,
  type TelegramDesk,
  connectTelegram,
  given,
  hears,
  notices,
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
