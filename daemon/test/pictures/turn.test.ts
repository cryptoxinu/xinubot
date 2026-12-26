import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calls, then, uses } from '../documents/support/talk.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { REAL, copied, page } from './support/eyes.ts';
import { lines } from '../support/two-models.ts';
import { SEER, answers, leftOver, pictureDaemon, saidIn } from './support/whole.ts';

const step = (_: unknown, i: number): Turn => uses('tool_search', { op: 'search', query: `boxes ${i}` });

test('pictures.requests: a picture goes out with one request of a turn, and with none after it', async (t) => {
  const d = await pictureDaemon(t, [
    ...Array.from({ length: 5 }, step),
    answers('A plan with four boxes.'),
    ...Array.from({ length: 4 }, (_, i) => answers(`Answer ${i}`)),
  ]);
  const { bytes, blob } = d.eyes.picture({ text: 'ROADMAP Q3', coverage: 5 });
  const thread = await d.thread();
  await d.shows(thread, 'What is this?', { bytes, name: 'board.png' });
  for (let i = 0; i < 4; i++) await d.shows(thread, `And ${i}?`);

  assert.deepEqual(d.pixels(), [[copied(blob)], ...Array.from({ length: 9 }, () => [])]);
  assert.ok(!d.pixels().flat().includes(bytes.toString('base64')), 'the original goes nowhere');
  assert.match(saidIn(d.script.seen[0]), /You see this picture with this request only/);
  for (const s of d.script.seen.slice(1)) {
    assert.match(saidIn(s), /Picture board\.png, file [0-9a-f]{64}: you saw it once.*ROADMAP Q3/s);
    assert.doesNotMatch(saidIn(s), /with this request only/);
  }
  // From the second request on everything that was sent stays as it was.
  const bodies = d.script.seen.map((s) => s.blocks.map((b) => `${b.role} ${b.body}`));
  for (let i = 2; i < bodies.length; i++) {
    const before = bodies[i - 1] ?? [];
    assert.deepEqual(bodies[i]?.slice(0, before.length - 1), before.slice(0, -1), `request ${i + 1}`);
  }
});

test('pictures.copy: the copy is made once, whoever sends the same picture, and nothing is left beside the blobs', async (t) => {
  const d = await pictureDaemon(t, [answers('A cat.'), answers('Still a cat.')]);
  const { bytes, blob } = d.eyes.picture({ takenAt: '2026-05-02 10:11' });
  await d.shows(await d.thread(), 'Who is it?', { bytes, name: 'cat.png' });
  await d.shows(await d.thread(), 'And now?', { bytes, name: 'cat-again.png' });
  assert.deepEqual(d.eyes.calls, [`text ${blob.slice(0, 6)} 0`, `convert ${blob.slice(0, 6)} 0`]);
  assert.deepEqual(d.pixels(), [[copied(blob)], [copied(blob)]]);
  assert.deepEqual(leftOver(d), []);
  const [note] = d.rows('SELECT width, height, taken_at, copy FROM blob_notes');
  assert.deepEqual([note?.['width'], note?.['height'], note?.['taken_at']], [1568, 1176, '2026-05-02 10:11']);
  // Nothing of a picture is in the log.
  assert.doesNotMatch(d.lines.join(''), /cat\.png|2026-05-02 10:11/);
});

test('pictures.words: a screenshot full of text costs no request with pixels', async (t) => {
  const d = await pictureDaemon(t, [answers('It is about the ferry.')]);
  const { bytes, blob } = d.eyes.picture({ text: page('The ferry leaves at nine'), coverage: 60 });
  await d.shows(await d.thread(), 'What does it say?', { bytes, name: 'chat.png' });
  assert.deepEqual(d.pixels(), [[]]);
  assert.match(saidIn(d.script.seen[0]), /code has read its words.*The ferry leaves at nine/s);
  assert.deepEqual(d.eyes.calls, [`text ${blob.slice(0, 6)} 0`]);
  assert.deepEqual(d.rows('SELECT blob FROM picture_reads'), []);
});

test('pictures.seeing: a model that sees nothing gets the words of one that does, with its name', async (t) => {
  const d = await pictureDaemon(
    t,
    [
      answers('A black cat on a chair.', 'eyes'),
      answers('It is a cat, as eyes/seer read it.'),
      answers('Yes.'),
    ],
    { blind: true, signIns: [SEER] },
  );
  const { bytes, blob } = d.eyes.picture();
  const thread = await d.thread();
  await d.shows(thread, 'Which animal is it?', { bytes, name: 'pet.png' });
  await d.shows(thread, 'Sure?');
  assert.deepEqual(d.pixels(), [[copied(blob)], [], []]);
  assert.match(saidIn(d.script.seen[0]), /The question: Which animal is it\?/);
  for (const s of d.script.seen.slice(1))
    assert.match(saidIn(s), /eyes\/seer has looked at it.*read by eyes\/seer.*A black cat on a chair\./s);
});

test('pictures.none: where no model sees, no byte of a picture leaves, and the bot is told so', async (t) => {
  const d = await pictureDaemon(t, [answers('Nobody could look at it.')], { blind: true });
  const { bytes } = d.eyes.picture({ text: 'EXIT', coverage: 2 });
  await d.shows(await d.thread(), 'What is it?', { bytes, name: 'door.png' });
  assert.deepEqual(d.pixels(), [[]]);
  assert.match(saidIn(d.script.seen[0]), /nobody has looked at it, as no model that can see.*EXIT/s);
});

test('pictures.secret: a picture with the number of a card goes to no model, and the number stays out of the note', async (t) => {
  const d = await pictureDaemon(t, [answers('That is a card.')], { signIns: [SEER] });
  const { bytes } = d.eyes.picture({ text: 'ACME BANK\n4111 1111 1111 1111\nVALID 01/30', coverage: 30 });
  await d.shows(await d.thread(), 'Keep this for me', { bytes, name: 'card.png' });
  assert.deepEqual(d.pixels(), [[]]);
  assert.match(saidIn(d.script.seen[0]), /it shows the number of a card, so no model gets to see it/);
  assert.doesNotMatch(saidIn(d.script.seen[0]), /4111 1111/);
  assert.doesNotMatch(JSON.stringify(d.rows('SELECT * FROM blob_notes')), /4111/);
  assert.ok(!d.eyes.calls.some((c) => c.startsWith('convert')), 'no copy is made of it');
});

test('pictures.secret: code itself tells the owner of a picture with a secret, once for each message', async (t) => {
  const d = await pictureDaemon(t, [answers('Kept.'), answers('A cat.'), answers('Both kept.')]);
  const card = d.eyes.picture({ text: 'ACME BANK\n4111 1111 1111 1111\nVALID 01/30', coverage: 30 });
  const login = d.eyes.picture({ text: 'Router\npassword: Trout-Lamp-91', coverage: 20 });
  const cat = d.eyes.picture({ text: 'CAT', coverage: 3 });
  const thread = await d.thread();
  await d.shows(thread, 'Keep this for me', { bytes: card.bytes, name: 'card.png' });
  const ONE =
    'A picture you sent shows the number of a card, so no model gets to see it. The vault takes no pictures yet: this one stays in the conversation until you delete it.';
  assert.deepEqual(lines(d, thread), [ONE], 'whatever the bot says of it');
  await d.shows(thread, 'And this?', { bytes: cat.bytes, name: 'cat.png' });
  assert.equal(lines(d, thread).length, 1, 'nothing of a picture without a secret');
  await d.shows(
    thread,
    'And these',
    { bytes: card.bytes, name: 'card.png' },
    { bytes: login.bytes, name: 'login.png' },
  );
  assert.match(
    lines(d, thread).at(-1) ?? '',
    /^2 pictures you sent show the number of a card and a password, so no model gets to see them\./,
  );
  assert.equal(lines(d, thread).length, 2);
});

test('pictures.secret: a card, a password and a key as the reader of the system gives them leave neither as pixels nor as words', async (t) => {
  const d = await pictureDaemon(t, [answers('These belong in the vault.')], { signIns: [SEER] });
  const files = REAL.map(({ name, read }) => ({ ...d.eyes.picture(read), name: `${name}.png` }));
  await d.shows(await d.thread(), 'Keep these for me', ...files);
  assert.deepEqual(d.pixels(), [[]]);
  assert.ok(!d.eyes.calls.some((c) => c.startsWith('convert')), 'no copy is made of any');
  const kept = JSON.stringify([d.rows('SELECT * FROM blob_notes'), [...d.index.whole.values()]]);
  for (const [i, { hides, name, secrets }] of REAL.entries()) {
    const [note] = d.rows('SELECT hides FROM blob_notes WHERE blob = ?', files[i]?.blob ?? '');
    assert.deepEqual([...new Set(JSON.parse(String(note?.['hides'])) as string[])], [hides], name);
    assert.match(saidIn(d.script.seen[0]), new RegExp(`${name}\\.png, file \\w{64}: it shows`));
    // An id begins with any digits.
    for (const part of secrets.filter((s) => s.length > 4 || s === '4111')) {
      assert.ok(
        !saidIn(d.script.seen[0])
          .replaceAll(/\b[0-9a-f]{64}\b/g, '')
          .includes(part),
        `${name} in the request`,
      );
      assert.ok(!kept.replaceAll(/\b[0-9a-f]{64}\b/g, '').includes(`${part} `), `${name} in what is kept`);
    }
  }
});

test('pictures.careful: a picture that only the quick reader has read is said to be unread, and none of it leaves until the other has', async (t) => {
  const look = then((all) =>
    calls('look', { op: 'at', file: /file ([0-9a-f]{64})/.exec(all)?.[1] ?? '', question: 'Which number?' }),
  );
  const d = await pictureDaemon(t, [look, answers('Not read yet.'), answers('That is a card.')]);
  // As the quick reader gives the card `card_beside`: no secret in it, but most of the number.
  const shown = { text: 'ACME BANK\n4111  EXP12128\n1111  CVV123\n1111\n1112', coverage: 4, careful: false };
  const { bytes, blob } = d.eyes.picture(shown);
  await d.shows(await d.thread(), 'What is it?', { bytes, name: 'card.png' });
  assert.match(saidIn(d.script.seen[0]), /card\.png.*not read yet/s);
  assert.match(saidIn(d.script.seen[1]), /timeout: this Mac is busy, so it is not read yet/);
  for (const s of d.script.seen) assert.doesNotMatch(saidIn(s), /ACME|EXP12128|CVV123/);
  assert.ok(!d.eyes.calls.some((c) => c.startsWith('convert')));
  await assert.rejects(d.host.port('pictures').open(blob), { code: 'policy_blocked' });
  Object.assign(shown, { text: 'ACME BANK\n4111  1111  1111  1111', careful: true });
  await d.shows(await d.thread(), 'And now?', { bytes, name: 'card.png' });
  assert.match(saidIn(d.script.seen[2]), /it shows the number of a card, so no model gets to see it/);
  assert.deepEqual(d.pixels(), [[], [], []]);
});

test('pictures.many: what is more than one request holds is looked at before it, each picture once', async (t) => {
  const seven = (n: number) => `Picture 1: the door\nPicture 2: the window (${n})`;
  const d = await pictureDaemon(t, [answers(seven(1)), answers('Seven rooms.')]);
  const files = Array.from({ length: 7 }, (_, i) => ({ ...d.eyes.picture(), name: `room-${i}.png` }));
  await d.shows(await d.thread(), 'Compare them', ...files);
  assert.deepEqual(d.pixels(), [
    files.slice(0, 2).map((f) => copied(f.blob)),
    files.slice(2).map((f) => copied(f.blob)),
  ]);
  assert.match(saidIn(d.script.seen[1]), /room-0\.png.*the door/s);
  assert.match(saidIn(d.script.seen[1]), /room-1\.png.*the window/s);
});

test('pictures.day: after forty looks of a day a picture waits for tomorrow, and the bot says why', async (t) => {
  const d = await pictureDaemon(t, [answers('Tomorrow.'), answers('Now I see it.')]);
  d.store.tx((tx) => {
    for (let i = 0; i < 40; i++)
      tx.prepare(
        "INSERT INTO picture_reads (space, run_id, blob, page, kind, created_at) VALUES ('personal', ?, 'x', 0, 'turn', ?)",
      ).run([`run_${i}`, d.host.clock.now()]);
  });
  const { bytes, blob } = d.eyes.picture();
  await d.shows(await d.thread(), 'What is it?', { bytes, name: 'one.png' });
  assert.match(saidIn(d.script.seen[0]), /the 40 pictures that models may look at in a day/);
  d.later(25 * 60 * 60_000);
  await d.shows(await d.thread(), 'And now?', { bytes, name: 'one.png' });
  assert.deepEqual(d.pixels(), [[], [copied(blob)]]);
});

test('pictures.fault: a damaged picture and a host that does not answer are said as they are', async (t) => {
  const d = await pictureDaemon(t, [answers('It is damaged.'), answers('Not yet.')]);
  const broken = d.eyes.picture({ error: 'invalid_file' });
  await d.shows(await d.thread(), 'What is it?', { bytes: broken.bytes, name: 'broken.png' });
  assert.match(saidIn(d.script.seen[0]), /broken\.png.*it cannot be read, as it is damaged/s);
  const lost = d.eyes.picture({ error: 'tool_failed' });
  await d.shows(await d.thread(), 'What is it?', { bytes: lost.bytes, name: 'lost.png' });
  assert.match(saidIn(d.script.seen[1]), /lost\.png.*not read yet/s);
  assert.deepEqual(d.pixels(), [[], []]);
});
