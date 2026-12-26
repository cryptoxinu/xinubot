import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { matchOf, putTombstone } from '../../src/memory/tombstones.ts';
import { type CaptureLab, captureLab, item, row } from '../support/capture-lab.ts';

const STILL = 15 * 60_000;
const inForce = (s: CaptureLab): string[] =>
  s.facts('valid_to IS NULL').map((f) => `${f.predicate.split('/')[0]} | ${f.value.replace(/\.$/, '')}`);
/** The owner has a message, or what a bot wrote, forgotten: it alone. */
const forgets = (s: CaptureLab, messageId: string): void =>
  s.store.tx((tx) => {
    putTombstone(tx, {
      ...{ id: s.newId('tmb'), kind: 'item', reason: '', mode: 'suppress', at: s.clock.now() },
      match: matchOf(tx, [messageId]),
    });
  });
const kept = (s: CaptureLab): number =>
  Number(
    s.store.readTx((r) => r.prepare("SELECT count(*) AS n FROM events WHERE type = 'memory.kept'").get())?.[
      'n'
    ],
  );
const skiff = item({ predicate: 'boat', value: 'Pipit', span: 'My boat is called Pipit' });

test('read.as_sent: what the owner has forgotten while a model reads it is not written, in either reading', async (t) => {
  await t.test('the first reading', async (t2) => {
    const s = captureLab(t2);
    const m = s.sent(s.chat(), 'My boat is called Pipit');
    s.writer = () => {
      forgets(s, m.messageId);
      return [skiff];
    };
    await s.capture.run(m.runId);
    assert.deepEqual([s.facts(), kept(s), s.requests.length], [[], 0, 1]);
  });
  await t.test('the second reading', async (t2) => {
    const s = captureLab(t2);
    const chat = s.chat();
    const first = await s.say(chat, 'My boat is called Pipit');
    await s.say(chat, 'We will meet Tomas Reyl at the pier');
    s.clock.set(STILL);
    s.writer = (said) => {
      if (said.includes('Pipit')) forgets(s, first.messageId);
      return [skiff, item({ subject: 'Tomas Reyl', predicate: 'meeting', value: 'at the pier' })];
    };
    await s.capture.session(chat);
    // What is left is read as it is now, and that alone.
    assert.deepEqual(inForce(s), ['appointment | at the pier']);
    assert.ok(!(s.requests.at(-1) ?? '').includes('Pipit'));
    assert.deepEqual(s.capture.unfinished().length, 1, 'the mark of what is hidden waits for an undo');
  });
  await t.test('what the bot had said', async (t2) => {
    const s = captureLab(t2);
    const chat = s.chat();
    const said = s.answers(chat, 'I will compare the three quotes.');
    const promise = item({
      ...{ kind: 'promise', by: 'assistant', predicate: 'compare quotes' },
      value: 'compare the three quotes',
    });
    s.writer = () => {
      forgets(s, said);
      return [promise];
    };
    await s.say(chat, 'Fine, let us do it that way then');
    assert.deepEqual(s.facts(), []);
    assert.ok(!(s.requests.at(-1) ?? '').includes('three quotes'));
  });
});

test('digest.whole: a second reading takes all that is due, the oldest first, and each thing once', async (t) => {
  const pier = item({ subject: 'Tomas Reyl', predicate: 'meeting', value: 'at the pier' });
  const last = item({ predicate: 'boat', value: 'Pipit' });
  const reads = (said: string) => [
    ...(said.includes('Tomas Reyl') ? [pier] : []),
    ...(said.includes('Pipit') ? [last] : []),
  ];
  const talk = async (t2: TestContext, between: string[]): Promise<{ s: CaptureLab; chat: string }> => {
    const s = captureLab(t2);
    const chat = s.chat();
    for (const words of ['We will meet Tomas Reyl at the pier', ...between, 'My boat is called Pipit'])
      await s.say(chat, words);
    s.clock.set(STILL);
    s.requests.length = 0;
    return { s, chat };
  };
  const many = Array.from({ length: 45 }, (_, n) => `Parcel number ${n + 1} came to the harbour office`);
  const long = Array.from({ length: 4 }, (_, n) => `Parcel ${n + 1} came late to the office. `.repeat(140));
  for (const [name, between] of [
    ['many messages', many],
    ['long messages', long],
  ] as const) {
    await t.test(name, async (t2) => {
      const { s, chat } = await talk(t2, between);
      s.writer = reads;
      await s.capture.session(chat);
      assert.deepEqual(inForce(s), ['appointment | at the pier', 'boat | Pipit']);
      assert.ok(s.requests.length > 1);
      assert.match(s.requests[0] ?? '', /Tomas Reyl/);
      const n = s.requests.length;
      await s.again().session(chat);
      assert.deepEqual([s.requests.length, s.capture.unfinished()], [n, []]);
    });
    await t.test(`${name}, and no model from the second part on`, async (t2) => {
      const { s, chat } = await talk(t2, between);
      s.writer = (said) => (s.requests.length > 1 ? new Error('gone') : reads(said));
      await s.capture.session(chat);
      assert.deepEqual(inForce(s), ['appointment | at the pier']);
      assert.deepEqual(s.capture.unfinished(), [chat]);
      s.requests.length = 0;
      s.writer = reads;
      await s.again().session(chat);
      assert.deepEqual(inForce(s), ['appointment | at the pier', 'boat | Pipit']);
      assert.ok(s.requests.every((r) => !r.includes('Tomas Reyl')));
      assert.deepEqual(s.capture.unfinished(), []);
    });
  }
});

test('digest.elsewhere: a second reading keeps nothing of the words that another part has taken', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  const words = 'We will meet Tomas Reyl at the pier';
  const taken = await s.say(chat, words);
  await s.say(chat, 'My boat is called Pipit');
  s.taken.set(taken.messageId, [{ start: 0, end: words.length }]);
  s.clock.set(STILL);
  s.writer = () => [
    item({ subject: 'Tomas Reyl', predicate: 'meeting', value: 'at the pier', span: words }),
    skiff,
  ];
  await s.capture.session(chat);
  assert.deepEqual([inForce(s), s.capture.unfinished()], [['boat | Pipit'], []]);
});

test('capture.whole: all of a long message is read, and what was pasted in it takes the room of nothing', async (t) => {
  const boat = 'My boat is called Pipit.';
  const vet = 'My vet is Dr Moss.';
  const reads = (said: string) => [
    ...(said.includes(boat) ? [item({ predicate: 'boat', value: 'Pipit' })] : []),
    ...(said.includes(vet) ? [item({ predicate: 'vet', value: 'Dr Moss' })] : []),
  ];
  await t.test('words of the owner', async (t2) => {
    const s = captureLab(t2);
    s.writer = reads;
    await s.say(s.chat(), `${boat} ${'The parcel came late to the office. '.repeat(700)}${vet}`);
    assert.deepEqual(inForce(s), ['boat | Pipit', 'vet | Dr Moss']);
    assert.equal(s.requests.length, 3);
  });
  await t.test('a paste between them', async (t2) => {
    const s = captureLab(t2);
    s.writer = reads;
    await s.say(s.chat(), [
      { type: 'text', text: boat, inputKind: 'typed' },
      { type: 'text', text: 'Somebody wrote all of this. '.repeat(900), inputKind: 'pasted' },
      { type: 'text', text: vet, inputKind: 'typed' },
    ]);
    assert.deepEqual(inForce(s), ['boat | Pipit', 'vet | Dr Moss']);
    assert.equal(s.requests.length, 1);
  });
});

const PELL = item({ predicate: 'dentist', value: 'Dr Pell', sensitive: true });
const MOSS = item({ predicate: 'dentist', value: 'Dr Moss', sensitive: true, updates: row('Dr Pell') });
/** The owner's dentist is known, and what they say next no model reads. */
async function unread(t: TestContext, words: string): Promise<{ s: CaptureLab; chat: string }> {
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = () => [PELL];
  await s.say(chat, 'My dentist is Dr Pell.');
  s.writer = () => new Error('gone');
  await s.say(chat, words);
  assert.equal(inForce(s).length, 2, 'code has kept it as it stands');
  s.requests.length = 0;
  return { s, chat };
}

test('capture.provisional: what code kept as it stood is read when a model answers, and gives way to what that finds', async (t) => {
  await t.test('a correction', async (t2) => {
    const { s, chat } = await unread(t2, 'My dentist is now Dr Moss.');
    s.clock.set(STILL);
    await s.capture.session(chat);
    assert.deepEqual([inForce(s).length, s.capture.unfinished()], [2, [chat]], 'still no model');
    s.writer = () => [MOSS];
    // Another start of the daemon reads it as well.
    await s.again().session(chat);
    const now = s.facts('valid_to IS NULL');
    assert.deepEqual(
      now.map((f) => f.value),
      ['Dr Moss'],
    );
    const n = s.requests.length;
    await s.again().redo();
    await s.again().session(chat);
    assert.deepEqual([inForce(s).length, s.requests.length, s.capture.unfinished()], [1, n, []]);
    const id = now[0]?.id ?? '';
    const note = s.facts("predicate GLOB 'said/*' AND value <> '(none)'")[0]?.id ?? '';
    s.store.readTx((r) => {
      assert.equal(s.ledger.current(r, note)?.id, id);
      assert.deepEqual(
        s.ledger.before(r, id).map((f) => f.value),
        ['Dr Pell'],
      );
      assert.ok(matchOf(r, [id]).refs.includes(note), 'forgotten with it');
    });
  });
  await t.test('a sentence that says more than was found', async (t2) => {
    const { s, chat } = await unread(
      t2,
      'My dentist is now Dr Moss and the spare oar is behind the boathouse.',
    );
    s.clock.set(STILL);
    s.writer = () => [MOSS];
    await s.capture.session(chat);
    const now = inForce(s);
    assert.equal(now.length, 2);
    assert.match(now[0] ?? '', /^said \| .*spare oar/);
    assert.equal(now[1]?.endsWith('| Dr Moss'), true);
    assert.deepEqual(s.capture.unfinished(), []);
  });
  await t.test('a sentence in which nothing was found', async (t2) => {
    const { s, chat } = await unread(t2, 'My dentist is now Dr Moss.');
    s.clock.set(STILL);
    s.writer = () => [];
    await s.capture.session(chat);
    assert.deepEqual([inForce(s).length, s.capture.unfinished()], [2, []]);
  });
  await t.test('one that the owner has changed since', async (t2) => {
    const { s, chat } = await unread(t2, 'My dentist is now Dr Moss.');
    const [note] = s.facts("predicate GLOB 'said/*'");
    assert.ok(note);
    const { kind, scope, space, subject, predicate, origin, labels, sensitive, knownTo } = note;
    s.store.tx((tx) =>
      s.ledger.write(tx, {
        ...{ kind, scope, space, subject, predicate, origin, labels, sensitive, knownTo },
        ...{ value: 'My dentist is now Dr Brandt', knownBy: 'owner', unsure: false },
        ...{ validFrom: s.clock.now(), source: 'mad_by_hand', instead: note.id },
      }),
    );
    s.clock.set(STILL);
    s.writer = () => [MOSS];
    await s.capture.session(chat);
    assert.equal(s.requests.length, 0);
    assert.ok(!inForce(s).some((x) => x.includes('Moss')));
  });
  await t.test('who may know it stays as the owner said', async (t2) => {
    const s = captureLab(t2);
    const chat = s.chat();
    s.writer = () => new Error('gone');
    await s.say(chat, 'My vet is Dr Moss.');
    const [note] = s.facts();
    assert.ok(note);
    s.store.tx((tx) => {
      const at = { id: 'msg_later', at: s.clock.now() };
      if (note.scope === 'owner') s.ledger.narrow(tx, note, { bot: 'one', space: 'work' }, at);
      else s.ledger.audience(tx, [note.id], { to: 'bot', bot: 'one' }, 'owner');
    });
    s.clock.set(STILL);
    s.writer = () => [item({ predicate: 'vet', value: 'Dr Moss' })];
    await s.capture.session(chat);
    assert.deepEqual(
      s.facts('valid_to IS NULL').map((f) => [f.knownTo, f.knownBy]),
      [[['one'], 'owner']],
    );
  });
});
