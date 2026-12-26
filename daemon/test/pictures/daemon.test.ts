import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { calls, seen, then } from '../documents/support/talk.ts';
import { ownerRoot } from '../support/folders.ts';
import { copied, page } from './support/eyes.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import {
  type PictureTest,
  SEER,
  answers,
  leftOver,
  pictureDaemon,
  saidIn,
  seenEnd,
} from './support/whole.ts';

/** The requests with pictures. A daemon that is a process of its own also asks for its memory. */
const sent = (d: PictureTest): string[][] => d.pixels().filter((all) => all.length > 0);

test('daemon.pictures: a picture of the owner reaches the model as its copy, and the answer reaches the phone', async (t) => {
  const d = await pictureDaemon(t, [answers('A whiteboard with three words.')]);
  const { bytes, blob } = d.eyes.picture({ text: 'NORTH EAST WEST', coverage: 4 });
  const thread = await d.thread();
  await d.shows(thread, 'What is on it?', { bytes, name: 'IMG_0001.HEIC' });
  assert.deepEqual(d.pixels(), [[copied(blob)]]);
  assert.equal(d.replies().at(-1), 'A whiteboard with three words.');
  const { events } = (await d.phone.call('GET', `/threads/${thread}/events?limit=200`)) as unknown as {
    events: { type: string; payload: { message?: { role: string } } }[];
  };
  assert.ok(events.some((e) => e.type === 'message.created' && e.payload.message?.role === 'bot'));
  d.script.check();
});

test('daemon.pictures: a picture in no folder is looked at after the signed yes, and never before it', async (t) => {
  const path = join(ownerRoot(t), 'scan.png');
  const d = await pictureDaemon(t, [
    calls('look', { op: 'at', file: path, question: 'Which colour is the door?' }),
    answers('Green.'),
    answers('The door is green.'),
  ]);
  const { bytes, blob } = d.eyes.picture({ text: 'EXIT', coverage: 2 });
  writeFileSync(path, bytes);
  const run = await d.ask(await d.thread(), `Which colour is the door in ${path}?`);
  assert.equal(run, 'needs_owner', d.lines.slice(-8).join(''));
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  assert.ok(String(card?.['body']).includes(path), 'the card names the file');
  assert.deepEqual([d.eyes.calls, d.pixels()], [[], [[]]], 'nobody has opened it');
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(d.pixels(), [[], [copied(blob)], []]);
  assert.match(seen(), /"text":"Green\.","readBy":"fake\/main"/);
  assert.equal(d.replies().at(-1), 'The door is green.');
  assert.deepEqual(leftOver(d), []);
});

test('daemon.pictures: a daemon that dies while a picture is read goes on, and the picture goes out once', async (t) => {
  const d = await pictureDaemon(t, [answers('A cat.')]);
  const { bytes, blob } = d.eyes.picture({ text: 'CAT', coverage: 3 });
  const thread = await d.thread();
  const reached = Promise.withResolvers<void>();
  let dies = true;
  d.eyes.before = async ({ method }) => {
    if (!dies || method !== 'convert') return;
    reached.resolve();
    await new Promise(() => undefined);
  };
  await d.phone.snapshot();
  d.phone.drop();
  const first = await d.asProcess();
  const run = await d.sends(thread, 'What is it?', { bytes, name: 'cat.png' });
  await reached.promise;
  first.child.kill('SIGKILL');
  await first.ended;
  dies = false;
  d.phone.drop();
  const second = await d.asProcess();
  assert.equal(await seenEnd(d, run), 'succeeded', second.lines().slice(-8).join('\n'));
  await second.helper.call('daemon.shutdown', {});
  await second.ended;
  assert.deepEqual(sent(d), [[copied(blob)]]);
  assert.match(saidIn(d.script.seen[0]), /What is it\?/);
  assert.deepEqual(leftOver(d), []);
  assert.equal(d.rows('SELECT id FROM picture_reads').length, 1, 'it counts once');
  assert.equal(d.replies().at(-1), 'A cat.');
});

test('daemon.pictures: a picture that had left before a crash leaves again and counts twice', async (t) => {
  const reached = Promise.withResolvers<void>();
  let dies = true;
  const d = await pictureDaemon(t, [
    then(() => {
      reached.resolve();
      return answers('Nobody hears this.');
    }),
    answers('A cat.'),
  ]);
  const { bytes, blob } = d.eyes.picture({ text: 'CAT', coverage: 3 });
  const thread = await d.thread();
  await d.phone.snapshot();
  d.phone.drop();
  const first = await d.asProcess();
  // The answer comes to a daemon that is no longer there.
  void reached.promise.then(() => dies && first.child.kill('SIGKILL'));
  const run = await d.sends(thread, 'What is it?', { bytes, name: 'cat.png' });
  await first.ended;
  dies = false;
  d.phone.drop();
  const second = await d.asProcess();
  assert.equal(await seenEnd(d, run), 'succeeded', second.lines().slice(-8).join('\n'));
  await second.helper.call('daemon.shutdown', {});
  await second.ended;
  assert.deepEqual(sent(d), [[copied(blob)], [copied(blob)]]);
  assert.deepEqual(
    d.rows('SELECT kind, sent FROM picture_reads').map((r) => [r['kind'], r['sent']]),
    Array(2).fill(['turn', 1]),
  );
});

test('pictures.count: a request that goes to another model after the first has failed counts again', async (t) => {
  const busy: Turn = {
    expect: { provider: 'fake' },
    events: [{ error: { code: 'provider_capacity', retryAfterMs: 3_600_000 } }],
  };
  // It stands behind `main`, so that the order is given.
  const behind = { signIns: [{ ...SEER, role: 'background' as const }] };
  const d = await pictureDaemon(t, [busy, answers('A cat.', 'eyes')], behind);
  const { bytes, blob } = d.eyes.picture({ text: 'CAT', coverage: 3 });
  await d.shows(await d.thread(), 'What is it?', { bytes, name: 'cat.png' });
  assert.deepEqual(d.pixels(), [[copied(blob)], [copied(blob)]]);
  assert.deepEqual(
    d.rows('SELECT sent FROM picture_reads').map((r) => r['sent']),
    [1, 1],
  );
});

test('pictures.links: an address counts as read when code has found it in a picture of the owner, and not when a model says it', async (t) => {
  const path = join(ownerRoot(t), 'flyer.png');
  const d = await pictureDaemon(t, [
    calls('look', { op: 'at', file: path }),
    answers('It names a site.'),
    calls('look', { op: 'at', file: path, question: 'Which address?' }),
    answers('https://made-up.example/?all=that'),
    answers('Another one.'),
  ]);
  const text = page('Tickets at https://ferry.example/book');
  writeFileSync(path, d.eyes.picture({ text }).bytes);
  const thread = await d.thread();
  for (const words of ['Read it', 'Look again']) {
    assert.equal(await d.ask(thread, words), 'needs_owner');
    assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  }
  const known = await d.host.port('addressRecord').addresses(thread);
  assert.deepEqual([...known], ['https://ferry.example/book']);
});
