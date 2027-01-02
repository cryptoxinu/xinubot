import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeReader } from '../support/fake-reader.ts';
import { VaultRefusal } from '../support/fake-vault.ts';
import { until } from '../support/model-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { type VaultLab, vaultLab } from '../support/vault-lab.ts';

/** A message that the reader is slow with: stored after two seconds, with the answer still to come. */
async function late(x: VaultLab, reader: FakeReader, thread: string, text: string) {
  const answer = reader.waits();
  const n = reader.asked.length;
  let isStored = false;
  const sent = x.say(thread, text).then((m) => {
    isStored = true;
    return m;
  });
  await until('the reader is asked', () => reader.asked.length > n);
  await x.g.clock.advance(1_999);
  assert.equal(isStored, false, 'it waits two seconds');
  await x.g.clock.advance(1);
  const { messageId, runId } = await sent;
  return { messageId, runId, answer };
}
/** The items that are there; one that went away leaves an empty row. */
const kept = (x: VaultLab) => x.items().filter((i) => i.state !== 'removed');
const HULU = 'my hulu one is marigold and lunch was great';

test('reader.late: a message waits two seconds and no longer, and what looks like a secret stays back until it is read', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  const m = await late(x, reader, thread, HULU);
  // The rest of the message is there from the start.
  assert.equal(x.text(m.messageId), 'my hulu one is [vault: Held back] and lunch was great');
  assert.deepEqual(
    kept(x).map((i) => i.title),
    ['Held back'],
  );
  assert.ok(!x.database().includes('marigold'));

  // Three seconds later the answer comes, and the message is what it had been in time.
  await x.g.clock.advance(3_000);
  m.answer('marigold');
  await until('it is put right', () => x.text(m.messageId).includes('[vault: Hulu]'));
  assert.equal(x.text(m.messageId), 'my hulu one is [vault: Hulu] and lunch was great');
  await until('the item that was held is gone', () => kept(x)[0]?.title === 'Hulu');
  assert.deepEqual(
    kept(x).map((i) => [i.title, i.fields()]),
    [['Hulu', { password: 'marigold' }]],
  );
  assert.ok(!x.database().includes('marigold'));
  assert.ok(x.database().includes('lunch was great'));
});

test('reader.late: words that were no secret come back, and a run reads the message once more', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  const m = await late(x, reader, thread, HULU);
  m.answer('NONE');
  await until('it is put right', () => x.text(m.messageId) === HULU);
  assert.deepEqual(kept(x), []);
  const [run] = x.g.rows('SELECT state FROM runs WHERE thread_id = ?', thread);
  assert.equal(run?.['state'], 'queued');
});

test('reader.late: without an answer the part stays in the vault, and one tap puts it back', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const m = await late(x, reader, x.g.thread(), HULU);
  m.answer(null);
  await x.g.clock.advance(10_000);
  assert.equal(x.text(m.messageId), 'my hulu one is [vault: Held back] and lunch was great');
  const [item] = x.items();
  await x.phone.change('POST', `/vault/items/${item?.id ?? ''}/put-back`, { messageId: m.messageId });
  assert.equal(x.text(m.messageId), HULU);
});

test('reader.late: what the owner put back meanwhile stays as they want it', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const m = await late(x, reader, x.g.thread(), HULU);
  const [item] = x.items();
  await x.phone.change('POST', `/vault/items/${item?.id ?? ''}/put-back`, { messageId: m.messageId });
  m.answer('marigold');
  await x.g.clock.advance(1_000);
  assert.equal(x.text(m.messageId), HULU);
  assert.deepEqual(kept(x), []);
});

/** The bot asks on a card. Gives the id of the card, and what stands on it. */
function question(x: VaultLab, threadId: string, prompt: string) {
  const card = x.g.host.store.tx((tx) =>
    tx.putCard({
      ...{ threadId, createdBy: 'bot', labels: NO_LABELS, kind: 'question' },
      body: { prompt, allowFreeText: true },
    }),
  );
  const answer = (): string => {
    const body = String(x.g.rows('SELECT body FROM cards WHERE id = ?', card)[0]?.['body']);
    return (JSON.parse(body) as { answer?: string }).answer ?? '';
  };
  return { card, answer };
}

test('reader.late: a short answer to a question for a secret stays back as a whole (LC-22)', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const { card, answer } = question(x, x.g.thread(), 'What is the code of the shed?');
  const read = reader.waits();
  const sent = x.phone.answer(card, { text: 'heron lamp seven' });
  await until('the reader is asked', () => reader.asked.length === 1);
  assert.deepEqual(reader.asked[0]?.before, [{ isBot: true, text: 'What is the code of the shed?' }]);
  await x.g.clock.advance(2_000);
  await sent;
  assert.equal(answer(), '[vault: Held back]');
  assert.ok(!x.database().includes('heron lamp'));
  read('heron lamp seven');
  await until('it has its name', () => /^\[vault: (?!Held back)[^\]]+\]$/.test(answer()));
  assert.ok(!x.database().includes('heron lamp'));
});

for (const reads of ['nobody', 'never'] as const)
  test(`an answer to a question for a secret, and the reader: ${reads}: it is held, with Undo (LC-22)`, async (t) => {
    const reader = new FakeReader();
    const x = await vaultLab(t, reads === 'never' ? { reader } : {});
    const say = async (text: string, prompt: string): Promise<ReturnType<typeof question>> => {
      const q = question(x, x.g.thread(), prompt);
      const n = reader.asked.length;
      const read = reads === 'never' ? reader.waits() : undefined;
      const sent = x.phone.answer(q.card, { text });
      if (read !== undefined) {
        await until('the reader is asked', () => reader.asked.length > n);
        await x.g.clock.advance(2_000);
        read(null);
      }
      await sent;
      await x.g.clock.advance(1_000);
      return q;
    };
    const wifi = await say('tangerine', 'What is the password of your wifi?');
    assert.equal(wifi.answer(), '[vault: Held back]');
    assert.ok(!x.database().includes('tangerine'));
    const [item] = kept(x);
    await x.phone.change('POST', `/vault/items/${item?.id ?? ''}/put-back`, { cardId: wifi.card });
    assert.equal(wifi.answer(), 'tangerine');
    // Asked as yes or no, and what of stands in the sentence before (LC-32).
    for (const [prompt, text] of [
      ['Do you have the PIN?', 'pomegranate'],
      ['Do you know the alarm code?', '4471'],
      ['Netflix wants you to log in again. What should I enter?', 'quince'],
    ] as const) {
      const q = await say(text, prompt);
      assert.equal(q.answer(), '[vault: Held back]', prompt);
    }
    assert.doesNotMatch(x.database(), /pomegranate|quince/);
  });

test('an answer that gives nothing, or to a question for no secret: it goes on as it is (LC-22)', async (t) => {
  const x = await vaultLab(t, {});
  for (const [prompt, text] of [
    ['What is the password of your wifi?', "i don't know"],
    ['What is the password of your wifi?', 'let me check, one moment'],
    ['Wie lautet das Passwort?', 'weiß ich gerade nicht'],
    ['Which colour do you want?', 'tangerine'],
    ['Do you want me to save the password?', 'later please'],
    ['Do you have the PIN?', 'yes'],
    ['Do you have the PIN?', 'no, sorry'],
  ] as const) {
    const q = question(x, x.g.thread(), prompt);
    await x.phone.answer(q.card, { text });
    assert.equal(q.answer(), text);
  }
});

/** The owner taps "Undo" on the chip with this name. */
async function undo(x: VaultLab, title: string, messageId: string): Promise<void> {
  const item = kept(x).find((i) => i.title === title);
  await x.phone.change('POST', `/vault/items/${item?.id ?? ''}/put-back`, { messageId });
}
/** Nobody would name it as a secret, and only who reads it knows. */
const BRICKS = 'is my netflix still on? i left 3300 on the desk for you';

test('reader.late: what only may be a value goes on as it was written, and what is named as a secret stays held without a limit (LC-4)', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  const n = await late(x, reader, thread, BRICKS);
  assert.equal(x.text(n.messageId), BRICKS);
  assert.deepEqual(kept(x), []);
  n.answer(null);
  await x.g.clock.advance(1_000);
  assert.equal(x.text(n.messageId), BRICKS);

  const h = await late(x, reader, thread, HULU);
  h.answer(null);
  await x.g.clock.advance(3 * 60 * 60_000);
  assert.equal(x.text(h.messageId), 'my hulu one is [vault: Held back] and lunch was great');
  await undo(x, 'Held back', h.messageId);
  assert.equal(x.text(h.messageId), HULU);
  assert.deepEqual(kept(x), []);
});

test('reader.late: the owner taps Undo on another chip first, and the answer still counts (LC-4)', async (t) => {
  for (const [answer, now] of [
    ['NONE', 'my hulu one is marigold, and the gate code is 4471'],
    ['marigold', 'my hulu one is [vault: Hulu], and the gate code is 4471'],
  ] as const) {
    const reader = new FakeReader();
    const x = await vaultLab(t, { reader });
    const m = await late(x, reader, x.g.thread(), 'the gate code is 4471. my hulu one is marigold');
    assert.equal(
      x.text(m.messageId),
      'the gate code is [vault: Gate code]. my hulu one is [vault: Held back]',
    );
    await undo(x, 'Gate code', m.messageId);
    // It is asked once more, about the text as it is now.
    m.answer(answer);
    const want = now.replace(/^(.*), and (the gate code is 4471)$/, '$2. $1');
    await until('it is put right', () => x.text(m.messageId) === want);
  }
});

test('reader.late: a daemon that ended meanwhile reads again what is held, or puts it back (LC-4)', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  const secret = await late(x, reader, thread, HULU);
  // The one before it is still being read, so this one waits for nobody.
  const none = await x.say(thread, BRICKS);
  assert.equal(x.text(none.messageId), BRICKS);
  await x.g.stop();
  reader.answer = ({ text }) => (text.includes('hulu') ? 'marigold' : 'NONE');
  await x.g.restart();
  await until('both are put right', () => !x.database().includes('Held back"'));
  assert.equal(x.text(secret.messageId), 'my hulu one is [vault: Hulu] and lunch was great');
  assert.equal(x.text(none.messageId), BRICKS);
  assert.ok(!x.database().includes('marigold'));
});

test('reader.late: what went on in plain words is taken out when the answer comes, and the next message does not wait', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  const text = 'is my netflix still on? the one for it goes 3300';
  const m = await late(x, reader, thread, text);
  assert.equal(x.text(m.messageId), text);
  const next = await x.say(thread, 'the usual gate, is it open on sunday?');
  assert.equal(x.text(next.messageId), 'the usual gate, is it open on sunday?');
  m.answer('3300');
  await until('it is out of the message', () => /goes \[vault: [^\]]+\]$/.test(x.text(m.messageId)));
  assert.ok(!x.database().includes('3300'));
  // From here on a message waits for its own answer again.
  await until('the next one is settled', () => reader.asked.length === 2);
  reader.answer = () => 'marigold';
  const third = await x.say(thread, HULU);
  assert.equal(x.text(third.messageId), 'my hulu one is [vault: Hulu] and lunch was great');
});

test('reader.late: the owner has stopped the run, and no other one begins (LC-7)', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  const m = await late(x, reader, thread, HULU);
  await x.phone.change('POST', `/runs/${m.runId}/cancel`, {});
  m.answer('NONE');
  await until('it is put right', () => x.text(m.messageId) === HULU);
  assert.deepEqual(
    x.g.rows('SELECT state FROM runs WHERE thread_id = ?', thread).map((r) => r['state']),
    ['cancelled'],
  );
});

test('reader.late: an ordinary word leaves its own message alone, and no older one (LC-1)', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  const older = await x.say(thread, 'we fly to Crete in summer with the kids');
  const m = await late(x, reader, thread, 'my hulu one is summer and lunch was great');
  m.answer('summer');
  await until('it is put right', () => x.text(m.messageId).includes('Hulu'));
  assert.equal(x.text(older.messageId), 'we fly to Crete in summer with the kids');
});

test('reader.late: messages of two devices are stored in the order in which they came (LC-16)', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  const mac = await x.add('mac');
  const { promise, resolve } = Promise.withResolvers<string>();
  reader.answer = ({ text }) => (text === HULU ? promise : 'NONE');
  const first = x.say(thread, HULU);
  await until('the reader is asked', () => reader.asked.length === 1);
  const second = x.say(thread, 'the password is too long', mac);
  await until('it is asked about the second one', () => reader.asked.length === 2);
  // The second one is read by now, and would be stored if it did not wait for the first.
  for (let i = 0; i < 5; i++) await x.phone.call('GET', '/inbox');
  resolve('marigold');
  const ids = [(await first).messageId, (await second).messageId];
  const rows = x.g.rows("SELECT id FROM messages WHERE source = 'owner' ORDER BY id");
  assert.deepEqual(
    rows.map((r) => r['id']),
    ids,
  );
});

test('reader.late: a word that stops a run waits for no other message (LC-16)', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  await x.say(thread, 'book a table');
  const answer = reader.waits();
  const first = x.say(thread, HULU);
  await until('the reader is asked', () => reader.asked.length === 1);
  await x.say(thread, 'stop', await x.add('mac'));
  answer('NONE');
  await first;
});

test('reader.late: a password in words has its doubt whenever it is read, and the longer one lies beside it (LC-28)', async (t) => {
  const text = 'my hulu one is salt and pepper';
  for (const when of ['in time', 'late'] as const) {
    const reader = new FakeReader(() => 'salt and pepper');
    const x = await vaultLab(t, { reader });
    const thread = x.g.thread();
    let id: string;
    if (when === 'late') {
      const m = await late(x, reader, thread, text);
      m.answer('salt and pepper');
      id = m.messageId;
      await until('it is put right', () => x.text(id).includes('Hulu'));
    } else id = (await x.say(thread, text)).messageId;
    assert.equal(x.text(id), 'my hulu one is [vault: Hulu, end in doubt]', when);
    assert.deepEqual(
      kept(x).map((i) => i.fields()),
      [{ password: 'salt', longer: 'salt and pepper' }],
      when,
    );
  }
});

test('reader: the whole of a password takes the place of the part that code found, in time and late (LC-26)', async (t) => {
  const text = 'my netflix password is live and let die';
  for (const when of ['in time', 'late'] as const) {
    const reader = new FakeReader(() => 'live and let die');
    const x = await vaultLab(t, { reader });
    const thread = x.g.thread();
    let id: string;
    if (when === 'late') {
      const m = await late(x, reader, thread, text);
      id = m.messageId;
      assert.match(x.text(id), /\[vault: Netflix, end in doubt\] and let die$/);
      m.answer('live and let die');
      await until('it is put right', () => !x.text(id).includes('let die'));
    } else id = (await x.say(thread, text)).messageId;
    assert.equal(x.text(id), 'my netflix password is [vault: Netflix, end in doubt]', when);
    await until('one item is left', () => kept(x).length === 1);
    assert.deepEqual(kept(x)[0]?.fields(), { password: 'live', longer: 'live and let die' }, when);
    assert.ok(!x.database().includes('let die'), when);
  }
});

test('reader.late: a user name stays with the password that is longer than code thought (LC-26)', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const text = 'netflix login sam@example.com, password is live and let die';
  const m = await late(x, reader, x.g.thread(), text);
  m.answer('live and let die');
  await until('it is put right', () => !x.text(m.messageId).includes('let die'));
  await until('one item is left', () => kept(x).length === 1);
  assert.deepEqual(kept(x)[0]?.fields(), {
    ...{ user: 'sam@example.com', password: 'live', longer: 'live and let die' },
  });
});

test('reader.late: a message that fails does not let the next one past the one before it (LC-31)', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  const answer = reader.waits();
  const first = x.say(thread, HULU);
  await until('the reader is asked', () => reader.asked.length === 1);
  reader.answer = () => 'NONE';
  // The second one has a value and nobody seals it.
  const { vault } = x.mac;
  vault.seal = () => {
    throw new VaultRefusal('no key');
  };
  await assert.rejects(x.say(thread, 'the gate code is 4471', await x.add('mac')));
  Reflect.deleteProperty(vault, 'seal');
  const third = x.say(thread, 'and what is for lunch?', await x.add('mac'));
  for (let i = 0; i < 5; i++) await x.phone.call('GET', '/inbox');
  answer('NONE');
  const ids = [(await first).messageId, (await third).messageId];
  const rows = x.g.rows("SELECT id FROM messages WHERE source = 'owner' ORDER BY id");
  assert.deepEqual(
    rows.map((r) => r['id']),
    ids,
  );
});

/** What the owner says next, while the first message is held. */
const NEXT = 'did you get marigold right?';
test('reader.late: the next message that says a word of what is held is held as well, and settled with it (LC-29)', async (t) => {
  for (const [answer, now] of [
    ['marigold', 'did you get [vault: Hulu] right?'],
    ['NONE', NEXT],
    [null, 'did you get [vault: Held back] right?'],
  ] as const) {
    const reader = new FakeReader();
    const x = await vaultLab(t, { reader });
    const thread = x.g.thread();
    const m = await late(x, reader, thread, HULU);
    // The reader alone would say nothing of the second one.
    reader.answer = () => 'NONE';
    const next = await x.say(thread, NEXT);
    assert.equal(x.text(next.messageId), 'did you get [vault: Held back] right?');
    assert.ok(!x.database().includes('marigold'));
    const other = await x.say(thread, 'and what is for lunch then?');
    assert.equal(x.text(other.messageId), 'and what is for lunch then?', 'a word of every day is none');
    m.answer(answer);
    if (answer === null) {
      await x.g.clock.advance(1_000);
      const more = await x.say(thread, 'marigold it is');
      assert.equal(x.text(more.messageId), '[vault: Held back] it is', 'nobody has read it');
      await x.g.clock.advance(5 * 60_000);
    }
    await until('both are settled', () => x.text(next.messageId) === now);
    if (answer === 'marigold') {
      assert.deepEqual(
        kept(x).map((i) => [i.title, i.fields()]),
        [['Hulu', { password: 'marigold' }]],
      );
      assert.ok(!x.database().includes('marigold'));
    }
  }
});

test('reader.late: without a reader the repeat is held too, and another space knows nothing of it (LC-29)', async (t) => {
  const x = await vaultLab(t, {});
  const thread = x.g.thread();
  const { card } = question(x, thread, 'What is the password of your wifi?');
  await x.phone.answer(card, { text: 'tangerine' });
  const next = await x.say(thread, 'or is it tangerine with a big T');
  assert.equal(x.text(next.messageId), 'or is it [vault: Held back] with a big T');
  const other = await x.say(x.g.thread({ space: 'personal' }), 'a tangerine please');
  assert.equal(x.text(other.messageId), 'a tangerine please');
  // Much later nobody knows the word any more: the daemon keeps none.
  await x.g.clock.advance(6 * 60_000);
  const much = await x.say(thread, 'buy a tangerine');
  assert.equal(x.text(much.messageId), 'buy a tangerine');
});

test('reader.late: messages sent in one go: the second waits for the hold of the first, and the third for both (LC-29, LC-31)', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  const { promise, resolve } = Promise.withResolvers<string>();
  reader.answer = ({ text }) => (text === HULU ? promise : 'NONE');
  const first = x.say(thread, HULU);
  await until('the reader is asked', () => reader.asked.length === 1);
  const second = x.say(thread, NEXT, await x.add('mac'));
  const third = x.say(thread, 'and what is for lunch then?', await x.add('mac'));
  for (let i = 0; i < 5; i++) await x.phone.call('GET', '/inbox');
  await x.g.clock.advance(2_000);
  const ids = [(await first).messageId, (await second).messageId, (await third).messageId];
  assert.equal(x.text(ids[1]!), 'did you get [vault: Held back] right?');
  assert.deepEqual(
    x.g.rows("SELECT id FROM messages WHERE source = 'owner' ORDER BY id").map((r) => r['id']),
    ids,
  );
  resolve('marigold');
  await until('it is settled', () => x.text(ids[1]!) === 'did you get [vault: Hulu] right?');
});

test('reader.late: a daemon that ended meanwhile settles both (LC-29)', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  const m = await late(x, reader, thread, HULU);
  reader.answer = () => 'NONE';
  const next = await x.say(thread, NEXT);
  await x.g.stop();
  reader.answer = ({ text }) => (text.includes('hulu') ? 'marigold' : 'NONE');
  await x.g.restart();
  await until('it is settled', () => x.text(next.messageId) === 'did you get [vault: Hulu] right?');
  assert.equal(x.text(m.messageId), 'my hulu one is [vault: Hulu] and lunch was great');
});

test('reader: it is told what stood before without the doubt, whose words it would take for a value', async (t) => {
  const reader = new FakeReader(() => 'salt and pepper');
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  await x.say(thread, 'my hulu one is salt and pepper');
  reader.answer = () => 'NONE';
  await x.say(thread, 'and the netflix one is new');
  assert.deepEqual(reader.asked.at(-1)?.before, [{ text: 'my hulu one is [vault: Hulu]' }]);
});
