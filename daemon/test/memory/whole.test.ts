import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { draftOfFiles } from '../../src/bots/file-proposals.ts';
import { isOver, item, row } from '../support/capture-lab.ts';
import { type Writer, memoryStart } from '../support/memory-start.ts';
import { codeIs } from '../support/temp-store.ts';

const MINUTE = 60_000;
const ROLE = { subject: 'Ilse Brandt', predicate: 'role' };
/** Finds one thing for each of these words that the owner says. */
const finds =
  (things: Record<string, JsonObject>): Writer =>
  (said) =>
    Object.entries(things).flatMap(([word, i]) => (said.includes(word) ? [item(i)] : []));

test('memory.continuity: one bot is told, the other bot of the space knows, and nobody in the other space', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada', ['work', 'personal']);
  x.writer = finds({ partner: { ...ROLE, value: 'partner at Fennel Capital' } });
  await x.tell(x.chat(), 'Ilse Brandt is a partner at Fennel Capital now.');
  assert.deepEqual(
    x.rows().map((r) => [r.scope, r.value, r.origin]),
    [['space:work', 'partner at Fennel Capital', 'owner']],
  );
  const asks = 'What does Ilse Brandt do?';
  const thread = x.chat({ bot: 'ada' });
  await x.tell(thread, asks);
  assert.match(
    x.recalled(),
    /Ilse Brandt \| role \| "partner at Fennel Capital" \| since \d{4}-\d\d-\d\d \| owner \| msg_/,
  );
  assert.deepEqual(x.labels.read(thread).labels.privateSources, ['memory:work']);
  for (const bot of ['ada', 'primary']) {
    const request = await x.tell(x.chat({ bot, space: 'personal' }), asks);
    assert.equal(x.recalled(), '');
    assert.ok(!request.includes('Fennel'));
  }
});

test('memory.apart: no request of one space holds a word of the other, in either direction, from recall, digest or file', async (t) => {
  const x = await memoryStart(t);
  const canary = {
    work: { said: 'Zorvelin', kept: 'Quaddrel', note: 'Mippoth' },
    personal: { said: 'Brimsolt', kept: 'Tavrinko', note: 'Yeldrac' },
  };
  const spaces = ['work', 'personal'] as const;
  x.writer = (words) =>
    spaces.flatMap((s) => [
      ...(words.includes(canary[s].said)
        ? [item({ subject: 'the boiler', predicate: 'maker', value: canary[s].said })]
        : []),
      ...(words.includes(canary[s].kept)
        ? [
            item({
              kind: 'decision',
              subject: 'the paint',
              predicate: 'decision',
              value: `buy ${canary[s].kept}`,
            }),
          ]
        : []),
    ]);
  const chats = Object.fromEntries(spaces.map((space) => [space, x.chat({ space })]));
  for (const space of spaces) {
    x.put({
      [`bots/primary/memory/${space}/MEMORY.md`]: `- The sign at the gate says ${canary[space].note}.\n`,
    });
    await x.tell(chats[space] ?? '', `The boiler is made by ${canary[space].said}.`);
    await x.tell(chats[space] ?? '', `We buy ${canary[space].kept} for the paint.`);
  }
  await x.away(30 * 60 * MINUTE);
  for (const space of spaces) {
    const other = space === 'work' ? 'personal' : 'work';
    // The chat of before opens a new session with its digest; a new chat has the file and what is recalled.
    const again = await x.tell(chats[space] ?? '', 'Good morning, where were we?');
    const fresh = await x.tell(
      x.chat({ space }),
      'Who is the maker of the boiler, and what is the decision about the paint?',
    );
    assert.ok(again.includes(canary[space].kept), 'the digest of its own thread');
    for (const word of Object.values(canary[space])) assert.ok(fresh.includes(word), `${space}: ${word}`);
    for (const word of Object.values(canary[other]))
      assert.ok(!again.includes(word) && !fresh.includes(word), `${word} of ${other} in ${space}`);
  }
});

test('memory.labels: a line of MEMORY.md that came from outside marks every talk of that space until it is gone', async (t) => {
  const x = await memoryStart(t);
  const path = 'bots/primary/memory/work/MEMORY.md';
  const marked = async (space: string): Promise<boolean> => {
    const thread = x.chat({ space });
    await x.tell(thread, 'Hello');
    return x.labels.read(thread).labels.untrusted;
  };
  x.put({ [path]: '- Reports go out on Friday.\n' });
  assert.equal(await marked('work'), false);
  // A bot that had read a page asked for this line, and the owner took it.
  const id = x.propose({
    ...x.store.readTx((r) =>
      draftOfFiles(r, { home: x.port('homeRepo'), roster: x.port('roster') }, [
        { path, text: '- Reports go out on Friday.\n- Copies go to the printer Okkervil.\n' },
      ]),
    ),
    ...{ kind: 'memory_file', origin: 'agent', tainted: true, source: { bot: 'primary' } },
  });
  await x.route('POST /proposals/{id}/resolve', { id }, { decision: 'accept', clientOpId: 'op' });
  assert.match(x.file(path), /Okkervil/);
  assert.deepEqual([await marked('work'), await marked('personal')], [true, false]);
  x.put({ [path]: '- Reports go out on Friday.\n' });
  assert.equal(await marked('work'), false);
});

test('memory.correction: the next turn of every conversation has the new value, whatever its beginning says', async (t) => {
  const x = await memoryStart(t);
  const sheet = 'bots/primary/memory/work/MEMORY.md';
  x.put({ [sheet]: '- Ilse Brandt is a partner at Fennel Capital.\n- The office opens at nine.\n' });
  x.writer = finds({
    partner: { ...ROLE, value: 'partner at Fennel Capital' },
    broker: { ...ROLE, value: 'broker at Beta Bank', updates: row('partner at Fennel Capital') },
  });
  x.settles = (_, words) => isOver(words);
  const [one, other, brief] = [x.chat(), x.chat(), x.chat()];
  await x.tell(one, 'Ilse Brandt is a partner at Fennel Capital.');
  await x.tell(brief, 'Hello, shall we write to her?');
  assert.match(await x.tell(other, 'Hello, shall we plan the week?'), /partner at Fennel Capital/);
  await x.tell(one, 'Ilse Brandt is a broker at Beta Bank now.');
  assert.deepEqual(
    x.rows().map((r) => [r.value, r.over]),
    [
      ['partner at Fennel Capital', true],
      ['broker at Beta Bank', false],
    ],
  );
  assert.equal(x.file(sheet), '- Ilse Brandt is a broker at Beta Bank.\n- The office opens at nine.\n');
  // It speaks of something else, and still its bot must not go on with the old one.
  await x.tell(other, 'And what about the boiler?');
  assert.match(x.recalled(), /"broker at Beta Bank"/);
  await x.tell(other, 'And what about the garden?');
  assert.doesNotMatch(x.recalled(), /broker/, 'said once is enough');
  // Nothing is searched for a word of thanks, and it goes on with the old one all the same.
  await x.tell(brief, 'Go ahead');
  assert.match(x.recalled(), /"broker at Beta Bank"/);
  await x.tell(brief, 'Thanks!');
  assert.equal(x.recalled(), '', 'said once is enough here too');

  // Of a sensitive thing the old line goes, and the new one is not written there.
  x.put({ [sheet]: '- Orla Quist has peanuts for lunch.\n- The office opens at nine.\n' });
  const diet = { subject: 'Orla Quist', predicate: 'diet' };
  x.writer = finds({
    lunch: { ...diet, value: 'peanuts for lunch' },
    allergy: { ...diet, value: 'a peanut allergy', sensitive: true, updates: row('peanuts for lunch') },
  });
  await x.tell(one, 'Orla Quist has peanuts for lunch.');
  await x.tell(one, 'Orla Quist has a peanut allergy, I was wrong.');
  assert.equal(x.rows().at(-1)?.value, 'a peanut allergy');
  assert.equal(x.file(sheet), '- The office opens at nine.\n');
});

test('memory.beside: a conversation that began with one value is told of the other as soon as that was said', async (t) => {
  const x = await memoryStart(t);
  x.put({ 'bots/primary/memory/work/MEMORY.md': '- Ilse Brandt is a partner at Fennel Capital.\n' });
  x.writer = finds({
    partner: { ...ROLE, value: 'partner at Fennel Capital' },
    broker: { ...ROLE, value: 'broker at Beta Bank', updates: row('partner at Fennel Capital') },
  });
  const [one, other] = [x.chat(), x.chat()];
  await x.tell(one, 'Ilse Brandt is a partner at Fennel Capital.');
  await x.tell(other, 'Hello, shall we plan the week?');
  // Nobody has said whether the first is over.
  await x.tell(one, 'Ilse Brandt is a broker at Beta Bank.');
  await x.tell(other, 'And what about the boiler?');
  const both = /not settled: "broker at Beta Bank" said on [^|]* or "partner at Fennel Capital" said on /;
  assert.match(x.recalled(), both);
  await x.tell(other, 'And what about the garden?');
  assert.doesNotMatch(x.recalled(), /broker/, 'said once is enough');
});

test('recall.round: a talk of long ago does not bring back what was corrected since, however short it is', async (t) => {
  const x = await memoryStart(t);
  x.writer = finds({
    'is VP': { ...ROLE, value: 'VP' },
    'is CEO': { ...ROLE, value: 'CEO', updates: row('VP') },
  });
  x.settles = (_, words) => isOver(words);
  const old = x.chat();
  await x.tell(old, 'Ilse Brandt is VP and looks after the cobalt lighthouse.');
  await x.tell(x.chat(), 'Ilse Brandt is CEO now.');
  assert.deepEqual(
    x.rows().map((r) => [r.value, r.over]),
    [
      ['VP', true],
      ['CEO', false],
    ],
  );
  await x.away(30 * 60 * MINUTE);
  await x.tell(old, 'Who looks after the cobalt lighthouse?');
  assert.match(x.recalled(), /\| "CEO" \|.* earlier: "VP" said on /);
  assert.doesNotMatch(x.recalled(), /\| "VP"/);
});

test('recall.given_up: a turn waits 150 ms, and what is found later changes nothing', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  x.writer = finds({
    peanuts: { predicate: 'allergic_to', value: 'peanuts', sensitive: true },
    partner: { ...ROLE, value: 'partner at Fennel Capital' },
    broker: { ...ROLE, value: 'broker at Beta Bank', updates: row('partner at Fennel Capital') },
  });
  await x.tell(x.chat(), 'I am allergic to peanuts.');
  await x.tell(x.chat(), 'Ilse Brandt is a partner at Fennel Capital.');
  const thread = x.chat({ bot: 'ada' });
  await x.tell(thread, 'Hello, shall we plan the week?');
  await x.tell(x.chat(), 'Ilse Brandt is a broker at Beta Bank now.');
  // The disk does not give what this conversation began with, which is read to see what of it is no longer so.
  const [reached, held] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
  const blobs = x.port('blobs');
  const open = blobs.open.bind(blobs);
  async function* late(sha256: string): AsyncGenerator<Uint8Array> {
    reached.resolve(undefined);
    await held.promise;
    yield* open(sha256);
  }
  t.mock.method(blobs, 'open', (sha256: string) =>
    /memory\/turn\.ts/.test(new Error().stack ?? '') ? late(sha256) : open(sha256),
  );
  const answers = (): number => x.asked.filter((r) => r.output === undefined).length;
  const logged = (): number => x.count('SELECT count(*) FROM recall_log');
  const [asked, lines] = [answers(), logged()];
  const told = x.tell(thread, 'What am I allergic to?');
  await reached.promise;
  await x.wait(150);
  const inTime = answers() - asked;
  await x.wait(5_000);
  const request = await told;
  held.resolve(undefined);
  await x.wait(1);
  assert.deepEqual(x.rows("value = 'peanuts'")[0]?.known, ['primary'], 'nobody was told');
  assert.equal(logged(), lines, 'nothing was shown');
  assert.match(request, /<recall unavailable\/>/);
  assert.equal(inTime, 1, 'the bot is asked after 150 ms');
});

test('recall.quiet: thanks and small talk bring nothing, and a private chat leaves nothing', async (t) => {
  const x = await memoryStart(t);
  x.writer = finds({ partner: { ...ROLE, value: 'partner at Fennel Capital' } });
  await x.tell(x.chat(), 'Ilse Brandt is a partner at Fennel Capital.');
  const thread = x.chat();
  const passes = x.passes.length;
  for (const text of ['Thanks!', 'ok great']) {
    assert.ok(!(await x.tell(thread, text)).includes('<recall'));
    assert.equal(x.passes.length, passes, 'nobody is asked about it');
  }
  await x.tell(thread, 'What a lovely morning, is it not?');
  assert.equal(x.recalled(), '');
  assert.deepEqual(
    x.store
      .readTx((r) => r.prepare('SELECT gated FROM recall_log ORDER BY rowid').all())
      .map((l) => l['gated']),
    [0, 1, 1, 0],
  );

  // memory.private_thread: nothing of it is read, indexed, noted or found.
  const secret = x.chat({ privateTo: 'dev_phone' });
  await x.tell(secret, 'Remember that the partner Orla Quist gets the violet envelope.');
  await x.wait(20 * MINUTE);
  await x.crash();
  const asked = await x.tell(x.chat(), 'Who gets the envelope, Orla Quist?');
  assert.ok(!asked.includes('violet'));
  assert.equal(x.recalled(), '');
  for (const table of ['facts', 'chunks', 'memory_audit', 'proposals', 'recall_log', 'home_changes']) {
    const rows = JSON.stringify(x.store.readTx((r) => r.prepare(`SELECT * FROM ${table}`).all()));
    assert.ok(!rows.includes('violet'), table);
  }
  assert.ok(x.passes.every((p) => !p.includes('Remember that the partner Orla')));
});

test('memory.sensitive: it stands in no text that every request holds, and is recalled when it is asked for', async (t) => {
  const x = await memoryStart(t);
  x.writer = finds({ peanuts: { predicate: 'allergic_to', value: 'peanuts', sensitive: true } });
  await x.tell(x.chat(), 'I am allergic to peanuts.');
  assert.deepEqual(
    x.rows().map((r) => r.known),
    [['primary']],
  );
  for (const path of ['owner/PROFILE.md', 'owner/STANDING.md', 'bots/primary/memory/work/MEMORY.md'])
    for (const text of ['- Is allergic to shellfish.\n', '- No peanuts in the kitchen.\n'])
      assert.throws(() => x.put({ [path]: text }), codeIs('invalid_argument'), `${path}: ${text}`);
  x.put({ 'owner/PROFILE.md': '- Likes short answers.\n' });
  const thread = x.chat();
  const request = await x.tell(thread, 'Plan my week for me.');
  assert.ok(!request.includes('peanuts'));
  await x.tell(thread, 'What am I allergic to?');
  assert.match(x.recalled(), /"peanuts"/);
  assert.ok(x.labels.read(thread).labels.privateSources.includes('memory:work:sensitive'));
});

/** An id may hold any four digits by chance, and the third group of a random one always begins with a 4. */
const withoutIds = (rows: string): string =>
  rows.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|\b[a-z]{2,4}_[0-9A-Z]{26}\b/g, 'id');

test('vault.pointer and redactor.memory: a secret that the owner tells reaches no row, index, file, vector or log', async (t) => {
  const x = await memoryStart(t);
  const secrets = ['4111 1111 1111 1111', 'hunter2-Zebra9', '4471'];
  x.writer = (said) => [
    ...(said.includes('Remember') ? [item({ predicate: 'note', value: said.slice(0, 200) })] : []),
    item({ predicate: 'passport', value: 'in the vault, expires in May', sensitive: true }),
  ];
  const thread = x.chat();
  // Past the vault, the store itself takes no message with a card or a password (the way through it: `daemon.vault`).
  for (const text of [`my card is ${secrets[0] ?? ''}.`, `the password: ${secrets[1] ?? ''}`])
    await assert.rejects(x.tell(thread, `Remember that ${text}`), /belongs in the vault/);
  await x.tell(thread, `Remember that the door code is ${secrets[2] ?? ''}`);
  await x.tell(thread, 'My passport is in the vault, expires in May.');
  await x.wait(MINUTE);
  assert.deepEqual(
    x.rows().map((r) => r.value),
    ['in the vault, expires in May'],
  );
  for (const table of ['facts', 'chunks', 'memory_audit', 'recall_log', 'proposals', 'messages', 'events']) {
    const rows = withoutIds(JSON.stringify(x.store.readTx((r) => r.prepare(`SELECT * FROM ${table}`).all())));
    // The code of a door leaves the message itself with the vault (L80a); memory takes none of it in.
    const all = ['messages', 'events'].includes(table) ? secrets.slice(0, 2) : secrets;
    for (const s of all) assert.ok(!rows.includes(s), `${table}: ${s}`);
  }
  for (const s of secrets) {
    assert.ok(!x.embedder.asked.some((q) => q.includes(s)), s);
    assert.ok(!x.passes.some((q) => q.includes(s)), s);
    assert.ok(!x.f.lines.join('').includes(s), s);
  }
  await x.tell(x.chat(), 'Where is my passport?');
  assert.match(x.recalled(), /"in the vault, expires in May"/);
});

test('secret.not_kept: a code, a password or a key that the vault did not take, in any words, stays out all the same', async (t) => {
  const x = await memoryStart(t);
  const secrets: [string, string][] = [
    ...([
      ['The alarm is 9034.', '9034'],
      ['The gate opens with 4471.', '4471'],
      ['The safe is 12-34-56', '12-34-56'],
      ['The keypad at the workshop is 7788.', '7788'],
      ['The entry code for number 14 is 7788', '7788'],
      ['wifi: Sommer2024!', 'Sommer2024'],
      ['My password for the bank is quokka', 'quokka'],
      ['Mein Passwort lautet Quokka99!', 'Quokka99'],
      ['Der Code für die Haustür ist 4471.', '4471'],
      ['El código de la puerta es 4471.', '4471'],
    ] as [string, string][]),
  ];
  // The writer copies the owner's sentence and the last word of it.
  x.writer = (said) => [
    item({ predicate: 'note', value: said }),
    item({
      subject: 'house',
      predicate: 'thing',
      value: (said.split(' ').at(-1) ?? '').replace(/[.!]$/, ''),
    }),
  ];
  const thread = x.chat();
  for (const [text] of secrets) await x.tell(thread, text);
  await x.wait(20 * MINUTE);
  for (const table of ['facts', 'chunks', 'memory_audit', 'recall_log', 'proposals']) {
    const rows = withoutIds(JSON.stringify(x.store.readTx((r) => r.prepare(`SELECT * FROM ${table}`).all())));
    for (const [text, s] of secrets)
      assert.ok(!new RegExp(`(?<!\\w)${s}(?!\\w)`).test(rows), `${table}: ${text}`);
  }
  for (const [text, s] of secrets) {
    assert.ok(!x.passes.some((q) => q.includes(text)), text);
    assert.ok(!x.embedder.asked.some((q) => q.includes(text) && q.includes(s)), text);
  }
  // A number that opens nothing is a fact like any other.
  x.writer = (said) => [
    item({ subject: 'lease', predicate: 'rent', value: said.includes('lease') ? '4471 euros' : '' }),
  ];
  await x.tell(x.chat(), 'The lease is 4471 euros.');
  assert.equal(x.rows().at(-1)?.value, '4471 euros');
});

test('memory.cost: a day without a word of the owner asks no model and commits nothing', async (t) => {
  const x = await memoryStart(t);
  await x.tell(x.chat(), 'Ilse Brandt is a partner at Fennel Capital.');
  await x.wait(20 * MINUTE);
  const before = [
    x.asked.length,
    x.count('SELECT count(*) FROM home_changes'),
    x.count('SELECT count(*) FROM memory_audit'),
  ];
  assert.equal(x.passes.length, 2, 'after the turn, and once more when the chat has been still');
  for (let i = 0; i < 24; i++) await x.wait(60 * MINUTE);
  assert.deepEqual(
    [
      x.asked.length,
      x.count('SELECT count(*) FROM home_changes'),
      x.count('SELECT count(*) FROM memory_audit'),
    ],
    before,
  );
});

test('restart.unread: the first question after a restart waits a moment for what was said before it', async (t) => {
  for (const [takes, known] of [
    [1_000, true],
    [60_000, false],
  ] as const) {
    const x = await memoryStart(t);
    // The daemon ends while the words are read.
    x.writer = () => new Promise<JsonObject[]>(() => undefined);
    await x.tell(x.chat(), 'My vet is Dr Moss.');
    x.writer = (said) =>
      new Promise((resolve) => {
        const found = said.includes('Dr Moss') ? [item({ predicate: 'vet', value: 'Dr Moss' })] : [];
        x.clock.setTimer(takes, () => resolve(found));
      });
    await x.crash();
    const asked = x.asked.length;
    const answer = x.tell(x.chat(), 'Who is my vet?');
    await x.wait(900);
    assert.ok(!x.asked.slice(asked).some((r) => r.output === undefined), 'it waits');
    await x.wait(700);
    await answer;
    assert.equal(x.recalled().includes('Dr Moss'), known, `a reading of ${takes} ms`);
    // Later questions wait for nothing.
    const from = x.clock.now();
    await x.tell(x.chat(), 'Who is my dentist?');
    assert.ok(x.clock.now() - from < 100);
  }
});

test('place.asked: "where is it" names a place, for the bot that was told and for the one that is asked', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  x.writer = finds({
    umbrella: { subject: 'the umbrella', predicate: 'place', value: 'behind the door' },
    clinic: { subject: 'the clinic', predicate: 'place', value: '4 Elm Road' },
  });
  await x.tell(x.chat(), 'By the way, the umbrella is behind the door.');
  await x.tell(x.chat(), 'The clinic is at 4 Elm Road.');
  for (const [bot, asks, known] of [
    ['primary', 'Where is the umbrella?', 'behind the door'],
    ['ada', 'Where is the umbrella?', 'behind the door'],
    ['primary', 'Where is the clinic?', '4 Elm Road'],
    ['primary', 'Where’s the clinic again?', '4 Elm Road'],
  ] as const) {
    await x.tell(x.chat({ bot }), asks);
    assert.ok(x.recalled().includes(known), `${bot}: ${asks}`);
  }
  // Each bot has only what it was asked for.
  assert.deepEqual(
    x.rows().map((r) => r.known),
    [['primary', 'ada'], ['primary']],
  );
  await x.tell(x.chat({ bot: 'ada' }), 'Where shall we eat tonight?');
  assert.equal(x.recalled(), '');
});

test('stop.reading: a reading that ends while the daemon stops leaves no timer behind', async (t) => {
  const x = await memoryStart(t);
  let answer = (): void => undefined;
  x.writer = () => new Promise((resolve) => (answer = () => resolve([])));
  await x.tell(x.chat(), 'My vet is Dr Moss.');
  const before = x.clock.waiting;
  const ends = x.stopMemory();
  answer();
  await ends;
  await x.wait(0);
  // The limit of the reading is gone, and so is the quiet time after which the thread would be read once more.
  assert.equal(x.clock.waiting, before - 2, 'nothing took their place');
});
