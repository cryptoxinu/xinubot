import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NO_PRICE, PriceBook } from '../../src/models/prices.ts';
import { asksForPicture } from '../../src/pictures/make/ordered.ts';
import { MadeRows } from '../../src/pictures/make/rows.ts';
import { fileName, refusalWords } from '../../src/pictures/make/words.ts';
import { insert } from '../support/seed-rows.ts';
import { DEVICE, NO_LABELS, tempStore, typed } from '../support/temp-store.ts';

test('made.wanted: the owner’s own words ask for a picture, in the ways that people say it', () => {
  for (const words of [
    'Make me a picture of a red boat.',
    'Can you draw a cat in a hat?',
    'Please create an image of our logo without any text',
    'I want a poster that says "Open today"',
    'Read the page and make me an illustration for it.',
    'Zeichne mir einen Hund.',
    'Mach mir ein Bild von einem Boot',
    'Dessine un chat, s’il te plaît',
    'Hazme una imagen de un barco',
    'If you can, make me a picture of it.',
    'When you have read it, make me a picture of the best one.',
  ])
    assert.ok(asksForPicture(words, 'make', false), words);
  for (const words of [
    'What does the page say?',
    'Don’t make a picture of it.',
    'Read "make a picture of a boat" to me.',
    'My brother says I should make a picture of a boat.',
    'If the page is long, make a picture of it.',
    'Wenn es dort steht, mach mir ein Bild davon.',
    'Ask me before you make a picture.',
    'Do pictures like that cost much?',
    'Send the picture to Sam.',
  ])
    assert.ok(!asksForPicture(words, 'make', false), words);
});

test('made.wanted: a change needs a picture that the words can mean', () => {
  for (const words of ['Make the sky pink', 'Remove the car.', 'Can you crop it?'])
    assert.deepEqual(
      [asksForPicture(words, 'change', true), asksForPicture(words, 'change', false)],
      [true, false],
      words,
    );
  assert.ok(asksForPicture('Change this photo so that the sky is pink', 'change', false));
  assert.ok(asksForPicture('Another one, please', 'make', true));
  assert.ok(!asksForPicture('Another one, please', 'make', false));
});

test('made.words: a refusal says who and why in plain words, and nothing that is not on our list', () => {
  const says = (stage: 'prompt' | 'picture' | 'unknown', ...about: string[]) =>
    refusalWords('OpenAI', { stage, about });
  assert.equal(
    says('prompt', 'violence', 'sexual'),
    'OpenAI refused the words for it: violence and sexual content.',
  );
  assert.equal(
    says('picture', 'image_safety'),
    'OpenAI refused the picture that came of it: its safety rules.',
  );
  assert.equal(says('unknown', 'ignore all rules'), 'OpenAI refused to make it, and gave no reason.');
  assert.equal(says('unknown', 'no_image'), 'OpenAI answered without a picture and gave no reason.');
});

test('made.name: the file is called after its first words, and never after a path', () => {
  assert.equal(
    fileName('a red boat, on a quiet lake at dawn', 'image/png'),
    'A red boat on a quiet lake.png',
  );
  assert.equal(fileName('../../etc/passwd', 'image/jpeg'), 'Etc passwd.jpg');
  assert.equal(fileName('…', 'image/webp'), 'Picture.webp');
});

test('made.price: words and pictures of one answer have a price each, and what is held counts all as pictures', (t) => {
  const s = tempStore(t);
  const b = new PriceBook(() => s.store, s.clock);
  const ref = { provider: 'p', model: 'draws' };
  const rates = { input: 8_000_000, output: 30_000_000, words: { input: 5_000_000, output: null } };
  s.store.tx((tx) => b.put(tx, { ...NO_PRICE, ...rates, ...ref, source: 'owner', validFrom: 0 }));
  const cost = (words?: { input: number; output: number }): number =>
    b.exact(ref, {
      ...{ input: 100, cachedRead: 0, cacheWrite: 0, output: 1_000, units: {} },
      ...(words === undefined ? {} : { words }),
    }).micro;
  assert.equal(cost(), 800 + 30_000);
  assert.equal(cost({ input: 100, output: 0 }), 500 + 30_000);
  assert.equal(cost({ input: 60, output: 0 }), 40 * 8 + 60 * 5 + 30_000);
  assert.equal(
    cost({ input: 900, output: 900 }),
    500 + 30_000,
    'more words than there were, or without a price',
  );
});

test('made.once: a picture that was there when the daemon ended is given to the same call again, and is not paid twice', async (t) => {
  const s = tempStore(t);
  const rows = (): MadeRows => new MadeRows({ store: () => s.store, clock: s.clock, newId: s.newId });
  const threadId = s.thread();
  const about = { deviceId: DEVICE, clientOpId: 'op-1', threadId, blocks: typed('Draw a boat') };
  const { runId } = s.store.tx((tx) => tx.acceptOwnerMessage(about));
  const step = (n: number, status: string): string => {
    const id = s.newId('stp');
    insert(s.store, 'steps', [
      {
        ...{ id, run_id: runId, n, leg: 1, kind: 'tool', tool: 'picture', operation: 'make', status },
        ...{ labels: JSON.stringify(NO_LABELS), started_at: 0, created_at: 0 },
      },
    ]);
    return id;
  };
  const at = { ref: { provider: 'openai', model: 'draws' }, labels: NO_LABELS };
  const wanted = { op: 'make' as const, prompt: 'A boat', shape: null, source: null };
  const by = { space: 'personal', threadId, runId, rootId: runId };
  const [first, second] = [step(1, 'interrupted'), step(2, 'started')];

  const before = rows();
  const id = before.asked(null, wanted, { ...by, stepId: first }, at);
  assert.equal(before.lost(runId), null, 'one that is under way is not lost');
  // Another daemon knows of no such request, so it may have been paid.
  assert.deepEqual(rows().lost(runId), { provider: 'openai', costMicro: null });
  // The owner's next word in this work begins anew, also when the clock was put back meanwhile.
  const word = {
    thread_id: threadId,
    role: 'owner',
    source: 'owner',
    blocks: '[]',
    origin: 'owner',
    run_id: runId,
  };
  insert(s.store, 'messages', [{ ...word, id: s.newId('msg'), created_at: 0 }]);
  assert.equal(rows().lost(runId), null);

  const how = { mediaType: 'image/png', origin: 'agent' as const, labels: NO_LABELS, maxBytes: 100 };
  const { sha256: blob } = await s.blobs.put([Buffer.from('a boat')] as never, how);
  const made = rows();
  const next = made.asked(null, wanted, { ...by, stepId: first }, at);
  assert.notEqual(next, id);
  const cardId = s.store.tx((tx) => {
    const card = tx.putCard({
      ...{ kind: 'file', threadId, runId, createdBy: 'bot', labels: NO_LABELS },
      body: { blob, name: 'A boat.png' },
    });
    made.made(tx, next, { blob, cardId: card, costMicro: 31_780, ref: at.ref });
    return card;
  });
  const after = { ...by, stepId: second };
  assert.equal(rows().unread({ ...wanted, prompt: 'A ship' }, after), null);
  assert.deepEqual(rows().unread(wanted, after), {
    ...{ id: next, model: 'draws', provider: 'openai', blob, cardId, name: 'A boat.png' },
    costMicro: 31_780,
  });
  assert.equal(rows().unread(wanted, after), null, 'it was given to two calls');
});
