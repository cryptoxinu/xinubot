import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Bot } from '../../src/bots/roster.ts';
import { ordersPicture } from '../../src/bots/said-picture.ts';
import { copyOf, smallCopyOf } from '../pictures/support/eyes.ts';
import { answers, leftOver, pictureDaemon } from '../pictures/support/whole.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

const sets = (args: JsonObject = {}): Turn => ({
  events: [
    {
      tool_call: {
        name: 'tool_call',
        args: { op: 'call', name: 'bot_admin', operation: 'set_picture', args },
      },
    },
    { stop: 'tool_calls' },
  ],
});

test('bot.said_picture: what the owner says of a picture that they sent is in force at once, with Undo, and a bot alone changes nothing', async (t) => {
  const d = await pictureDaemon(t, [
    ...[sets(), answers('That is me now.')],
    ...[sets(), answers('I see a tree.')],
    ...[sets(), answers('Done.')],
    ...[sets({ remove: true }), answers('Back to my own face.')],
  ]);
  assert.equal(await d.host.need('bots'), 'ready');
  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  const look = () => d.store.readTx((r) => d.host.port('roster').look(r, 'primary'));
  const { shape, colour } = look();
  const drawn = { shape, colour };
  const withPicture = (blob: string) => ({
    ...{ ...drawn, picture: sha256Hex(copyOf(blob)), small: sha256Hex(smallCopyOf(blob)) },
  });
  const line = () => {
    const [card] = d.rows(
      "SELECT id, body FROM cards WHERE kind = 'notice' AND state = 'open' AND body ->> 'code' = 'bot_picture' ORDER BY id DESC",
    );
    return {
      id: String(card?.['id']),
      text: String((JSON.parse(String(card?.['body'])) as JsonObject)['text']),
    };
  };
  const results = () => JSON.stringify(d.server.calls().at(-1));
  assert.deepEqual(look(), drawn);

  const thread = await d.thread();
  const first = d.eyes.picture();
  await d.shows(thread, 'Use this picture for yourself, please.', { bytes: first.bytes, name: 'IMG_1.HEIC' });
  assert.deepEqual(look(), withPicture(first.blob), results());
  assert.match(line().text, /has your picture now/);
  for (const copy of [copyOf(first.blob), smallCopyOf(first.blob)])
    assert.equal((await other.raw('GET', `/blobs/${sha256Hex(copy)}`)).status, 200);
  await d.phone.answer(line().id, { action: 'undo' });
  assert.deepEqual(look(), drawn, 'one tap brings the drawn face back');

  const second = d.eyes.picture();
  await d.shows(thread, 'What is on this photo of you?', { bytes: second.bytes, name: 'IMG_2.HEIC' });
  assert.deepEqual(look(), drawn, 'a question about a picture is no order');
  assert.match(results(), /only the owner chooses the picture of a bot/);

  await d.shows(thread, 'Now make it your face');
  assert.deepEqual(look(), withPicture(second.blob), results());
  await d.shows(thread, 'Take your picture away again');
  assert.deepEqual(look(), drawn, results());
  assert.match(line().text, /has its drawn face again/);
  assert.deepEqual(leftOver(d), []);
  d.script.check();
});

test('bot.said_picture: which words of the owner order it', () => {
  const bot = { slug: 'poppy', file: { name: 'Poppy' } } as unknown as Bot;
  const orders = (text: string, by = 'primary', isRemoval = false) =>
    ordersPicture(text, { bot, by, isRemoval });
  for (const text of [
    'Use this picture for Poppy',
    'use this for poppy.',
    "Make that Poppy's photo",
    "This is Poppy's new face",
    'Nimm dieses Bild für Poppy',
    'Usa esta foto para Poppy',
  ])
    assert.ok(orders(text), text);
  for (const text of [
    'What is on this picture?',
    'Use this picture',
    'Is this a photo of Poppy?',
    'Do not use this picture for Poppy',
    'Use this picture for Poppyseed',
    'Poppy, how are you?',
  ])
    assert.ok(!orders(text), text);
  assert.ok(orders('Use this as your picture', 'poppy'), 'said to the bot itself');
  assert.ok(!orders('Use this as your picture', 'primary'), 'said to another one');
  assert.ok(orders("Remove Poppy's picture", 'primary', true));
  assert.ok(!orders('Remove the picture', 'primary', true));
});
