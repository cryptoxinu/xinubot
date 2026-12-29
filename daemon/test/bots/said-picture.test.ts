import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { copyOf, smallCopyOf } from '../pictures/support/eyes.ts';
import { answers, leftOver, pictureDaemon } from '../pictures/support/whole.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation } from '../support/automations.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { NO_LABELS } from '../support/temp-store.ts';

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
const withPicture = (blob: string) => ({
  ...{ picture: sha256Hex(copyOf(blob)), small: sha256Hex(smallCopyOf(blob)) },
});

/** The whole daemon, with the face of its first bot and the line that tells of a new one. */
async function lab(t: TestContext, turns: Turn[]) {
  const d = await pictureDaemon(t, turns);
  assert.equal(await d.host.need('bots'), 'ready');
  const look = () => d.store.readTx((r) => d.host.port('roster').look(r, 'primary'));
  const { shape, colour } = look();
  const lines = () =>
    d
      .rows(
        "SELECT id, body FROM cards WHERE kind = 'notice' AND state = 'open' AND body ->> 'code' = 'bot_picture' ORDER BY id DESC",
      )
      .map((card) => ({
        id: String(card['id']),
        text: (JSON.parse(String(card['body'])) as { text: string }).text,
      }));
  return {
    ...{ d, look, lines, drawn: { shape, colour } },
    line: () => lines()[0] ?? assert.fail('no line tells of it'),
    results: () => JSON.stringify(d.server.calls().at(-1)),
  };
}

test('bot.said_picture: in whatever words the owner says it, their picture is in force at once, with one line and Undo', async (t) => {
  // None of these names a bot, or has the words that an order would have to have.
  const said = [
    'Update your profile picture to this',
    'Replace your picture with this one',
    'Swap your avatar for this photo',
    "Don't ask, just use this",
    // A photo alone is a message too.
    '',
  ];
  const { d, look, line, lines, drawn, results } = await lab(t, [
    ...said.flatMap(() => [sets(), answers('That is me now.')]),
    ...[sets({ from: 'before' }), answers('As before.')],
    ...[sets({ remove: true }), answers('Back to my own face.')],
    ...[sets({ from: 'before' }), answers('And the picture again.')],
  ]);
  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  assert.deepEqual(look(), drawn);
  const thread = await d.thread();
  const sent: string[] = [];
  for (const [i, text] of said.entries()) {
    const { bytes, blob } = d.eyes.picture();
    await d.shows(thread, text, { bytes, name: `IMG_${i}.HEIC` });
    assert.deepEqual(look(), { ...drawn, ...withPicture(blob) }, `${text}: ${results()}`);
    assert.equal(lines().length, i + 1, text);
    assert.match(line().text, /has your picture now/);
    sent.push(blob);
  }
  const [last = '', before = ''] = sent.toReversed();
  for (const copy of [copyOf(last), smallCopyOf(last)])
    assert.equal((await other.raw('GET', `/blobs/${sha256Hex(copy)}`)).status, 200);

  await d.shows(thread, 'Go back to how you looked before');
  assert.deepEqual(look(), { ...drawn, ...withPicture(before) }, results());
  assert.match(line().text, /has its picture from before again/);
  await d.phone.answer(line().id, { action: 'undo' });
  assert.deepEqual(look(), { ...drawn, ...withPicture(last) }, 'one tap takes it back');

  await d.shows(thread, 'Take it away again');
  assert.deepEqual(look(), drawn, results());
  assert.match(line().text, /has its drawn face again/);
  await d.shows(thread, 'No, that was better');
  assert.deepEqual(look(), { ...drawn, ...withPicture(last) }, results());
  assert.deepEqual(leftOver(d), []);
  d.script.check();
});

test('bot.said_picture: a picture that the bot made in this chat can be its face, and the drawn one comes back', async (t) => {
  const { d, look, line, drawn, results } = await lab(t, [
    answers('Hello.'),
    ...[sets({ from: 'made' }), answers('I wear it.')],
    ...[sets({ from: 'before' }), answers('As I was.')],
  ]);
  const thread = await d.thread();
  await d.shows(thread, 'Hello');
  const { bytes, blob } = d.eyes.picture();
  d.store.tx((x) => {
    d.host.port('blobs').putIn(x, bytes, { mediaType: 'image/png', origin: 'agent', labels: NO_LABELS });
    x.putCard({
      ...{ kind: 'file', body: { blob, name: 'me.png' }, threadId: thread },
      ...{ createdBy: 'bot', labels: NO_LABELS },
    });
  });
  await d.shows(thread, 'Lovely, wear that one');
  assert.deepEqual(look(), { ...drawn, ...withPicture(blob) }, results());
  assert.match(line().text, /has a new picture/);
  await d.shows(thread, 'Go back to how you looked before');
  assert.deepEqual(look(), drawn, results());
  d.script.check();
});

test('bot.said_picture: work in which the owner has said nothing changes no picture, and asks nobody', async (t) => {
  const { d, look, lines, drawn, results } = await lab(t, [
    ...[sets(), answers('That is me now.')],
    ...[sets({ remove: true }), answers('Done.')],
  ]);
  const { bytes, blob } = d.eyes.picture();
  await d.shows(await d.thread(), 'Wear this', { bytes, name: 'IMG_1.HEIC' });
  const now = { ...drawn, ...withPicture(blob) };
  assert.deepEqual(look(), now, results());

  assert.equal(await d.host.need('scheduler'), 'ready');
  const app = automationApp(d.phone);
  const { ref } = await app.put(automation({ prompt: 'Look at the shop.', why: WHY, tools: ['bot_admin'] }));
  await app.enable(ref);
  await app.run('shop');
  const state = () => d.rows("SELECT state FROM runs WHERE automation = 'shop'")[0]?.['state'];
  await until('it is over', () => ![undefined, 'queued', 'running'].includes(state() as string | undefined));
  assert.equal(state(), 'nothing_to_do', 'it waits for nobody and has nothing to tell');
  assert.deepEqual(look(), now);
  assert.match(results(), /this work has read no message of the owner/);
  assert.equal(lines().length, 1, 'only of the picture that the owner chose');
  assert.deepEqual(
    d.rows("SELECT kind FROM cards WHERE state = 'open' AND kind IN ('approval', 'question')"),
    [],
  );
  d.script.check();
});

/** Work that a time begins, with these tools. It is on, and the owner starts it by hand so that the test need not wait. */
async function begins(d: Awaited<ReturnType<typeof lab>>['d'], tools: string[]) {
  assert.equal(await d.host.need('scheduler'), 'ready');
  const app = automationApp(d.phone);
  const { ref } = await app.put(automation({ prompt: 'Look at the shop.', why: WHY, tools }));
  await app.enable(ref);
  await app.run('shop');
  const run = () => d.rows("SELECT id, thread_id, state, attended FROM runs WHERE automation = 'shop'")[0];
  const isOver = (): boolean => !['undefined', 'queued', 'running'].includes(String(run()?.['state']));
  return { run, over: () => until('it is over', isOver) };
}

test('bot.said_picture: a photo that the owner sends while an automation works is their order, and not before it is read', async (t) => {
  const { events } = sets();
  const { d, look, lines, drawn, results } = await lab(t, [
    { events: [{ stall_ms: 60_000 }, ...events] },
    ...[sets(), answers('That is me now.')],
  ]);
  // Its version names no tool at all.
  const { run, over } = await begins(d, []);
  await until('the model is asked', () => d.script.seen.length === 1);
  const { bytes, blob } = d.eyes.picture();
  const read = await d.sends(String(run()?.['thread_id']), 'Use this as your picture', {
    ...{ bytes, name: 'IMG_1.HEIC' },
  });
  assert.equal(read, run()?.['id'], 'it goes to the work that is there');
  await d.waited(60_000);
  await over();
  assert.match(results(), /this work has read no message of the owner/, 'what it did by itself before');
  assert.deepEqual(look(), { ...drawn, ...withPicture(blob) }, results());
  assert.equal(lines().length, 1);
  assert.equal(run()?.['attended'], 0, 'for all else nobody watches it');
  d.script.check();
});

test('bot.said_picture: an automation that is signed for just this changes the picture', async (t) => {
  const { d, look, line, drawn, results } = await lab(t, [
    ...[sets(), answers('That is me now.')],
    ...[sets({ remove: true }), answers('Done.')],
  ]);
  const { bytes, blob } = d.eyes.picture();
  await d.shows(await d.thread(), 'Wear this', { bytes, name: 'IMG_1.HEIC' });
  assert.deepEqual(look(), { ...drawn, ...withPicture(blob) }, results());
  const { over } = await begins(d, ['bot_admin.set_picture']);
  await over();
  assert.deepEqual(look(), drawn, results());
  assert.match(line().text, /has its drawn face again/);
  d.script.check();
});

test('bot.said_picture: from the command line nothing changes, and the bot says where it can be done', async (t) => {
  const { d, look, lines, drawn, results } = await lab(t, [
    ...[sets(), answers('That is me now.')],
    ...[sets({ remove: true }), answers('You can do that in the app.')],
  ]);
  const { bytes, blob } = d.eyes.picture();
  const thread = await d.thread();
  await d.shows(thread, 'Wear this', { bytes, name: 'IMG_1.HEIC' });
  d.store.tx((x) => x.prepare("UPDATE devices SET kind = 'cli' WHERE id = ?").run([d.phone.id]));
  assert.equal(await d.ask(await d.thread(), 'Take your picture away'), 'succeeded');
  assert.deepEqual(look(), { ...drawn, ...withPicture(blob) });
  assert.match(results(), /Tell the owner in one line that they can change it in the app/);
  assert.equal(lines().length, 1);
  d.script.check();
});
