import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { homeRef } from '../../src/memory/purge/files.ts';
import { digests } from '../../src/memory/tombstones.ts';
import { FakeLedger } from '../support/fake-ledger.ts';
import { item } from '../support/capture-lab.ts';
import { says } from '../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';

// What a purge takes out of a file of `home/`: the lines that say it, and no line beside them.

const [A, B] = ['bots/primary/notes/a.md', 'bots/primary/notes/b.md'];
const BOT = 'bots/ada/BOT.yaml';
const KEY = 'The spare key of the bakery hangs behind the blue door.';
const note = (...lines: string[]): string => ['---', 'space: work', '---', ...lines, ''].join('\n');

async function begin(t: TestContext): Promise<{ x: MemoryTest; ledger: FakeLedger }> {
  const ledger = new FakeLedger();
  return { x: await memoryStart(t, { extend: ledger.extend }), ledger };
}
const idOf = (x: MemoryTest, sql: string, ...args: string[]): string =>
  String(x.store.readTx((r) => r.prepare(sql).get(args))?.['id']);
/** The owner says it, and the id of that message. */
async function said(x: MemoryTest, text: string): Promise<string> {
  const thread = x.chat();
  await x.tell(thread, text, says('Noted.'));
  return idOf(x, "SELECT id FROM messages WHERE role = 'owner' AND thread_id = ?", thread);
}
const passage = (x: MemoryTest, path: string, words: string): string =>
  idOf(x, 'SELECT id FROM chunks WHERE path = ? AND instr(text, ?) > 0', path, words);
async function purge(x: MemoryTest, refs: string[]): Promise<void> {
  const p = x.port('purger');
  const g = await p.gather(refs);
  await p.written(x.tx((t) => p.begin(t, g, false)));
  await p.idle();
}
const inHome = (list: { place: string; ref: string; preview: string }[]) =>
  list.filter((i) => i.place === 'home/');
const notice = (x: MemoryTest): string =>
  JSON.stringify(x.openCards('notice').find((c) => c.body['code'] === 'purge_done')?.body['text']);

test('purge.lines: a line with other words of its own is only shown where a text ends in it', async (t) => {
  const { x } = await begin(t);
  const id = await said(x, `${KEY}\nThanks`);
  const rest = ['Thanks to Eva for the bread.', 'Mira paints.'];
  x.put({ [A]: note(KEY, ...rest) });
  const { places, mayHold } = await x.port('purger').card([id], '');
  assert.deepEqual(
    inHome(places).map((i) => i.preview),
    [KEY],
  );
  assert.deepEqual(
    inHome(mayHold).map((i) => i.preview),
    [rest[0]],
  );
  await purge(x, [id, ...places.map((i) => i.ref)]);
  assert.equal(x.file(A), note(...rest));
});

test('purge.lines: a text that begins and ends inside of lines takes none, and each of them has its tick', async (t) => {
  const { x } = await begin(t);
  const id = await said(x, KEY);
  const lines = [
    'Tom says: the spare key of the',
    'bakery hangs behind',
    'the blue door. Ask Eva for bread.',
  ];
  x.put({ [A]: note(...lines, 'Mira paints.') });
  const { places, mayHold } = await x.port('purger').card([id], '');
  assert.deepEqual(places, []);
  const shown = inHome(mayHold);
  assert.deepEqual(shown.map((i) => i.preview).sort(), [...lines].sort());
  assert.equal(mayHold.length, shown.length, 'the passage of the index is not offered beside them');
  await purge(x, [id, ...shown.flatMap((i) => (i.preview === lines[1] ? [i.ref] : []))]);
  assert.equal(x.file(A), note(lines[0] ?? '', lines[2] ?? '', 'Mira paints.'));
});

test('purge.lines: a fact is in one line, and not in the end of one and the start of the next', async (t) => {
  const { x } = await begin(t);
  x.writer = (words) =>
    words.includes('tea house') ? [item({ subject: 'Orla', predicate: 'meets', value: 'tea house' })] : [];
  await said(x, 'Orla meets us at the tea house.');
  await x.wait(1);
  const [fact] = x.rows();
  assert.equal(fact?.value, 'tea house');
  const rest = ['Eva drinks green tea', 'House keys are with Tom', 'Mira paints.'];
  x.put({ [A]: note('Orla meets us at the tea house.', ...rest), [B]: note(...rest) });
  const { places, mayHold } = await x.port('purger').card([fact.id], '');
  assert.deepEqual([...inHome(places), ...mayHold], []);
  assert.ok(!places.some((i) => i.place === 'chunks'), 'nor is the other note said to hold it');
  await purge(x, [fact.id]);
  assert.deepEqual([x.file(A), x.file(B)], [note(...rest), note(...rest)]);
});

test('purge.lines: with the line of a fact goes no other line of the message, unless the owner ticks it', async (t) => {
  const { x } = await begin(t);
  x.writer = (words) =>
    words.includes('tea house') ? [item({ subject: 'Orla', predicate: 'meets', value: 'tea house' })] : [];
  const id = await said(x, `Orla meets us at the tea house.\n${KEY}`);
  await x.wait(1);
  x.put({ [A]: note('Orla is at the tea house.', KEY, 'Mira paints.') });
  const card = await x.port('purger').card([id], '');
  assert.deepEqual(
    inHome(card.places).map((i) => i.preview),
    [KEY],
  );
  assert.ok(card.items.some((i) => i.goesWith === true && i.preview === 'Orla is at the tea house.'));
  await purge(x, [id]);
  assert.equal(x.file(A), note(KEY, 'Mira paints.'));
  assert.match(notice(x), /still stand in the places that you left/);
});

test('purge.lines: a fact of one space takes no line of another along, and the owner is asked', async (t) => {
  const { x } = await begin(t);
  x.writer = (words) =>
    words.includes('tea house') ? [item({ subject: 'Orla', predicate: 'meets', value: 'tea house' })] : [];
  await x.tell(x.chat({ space: 'personal' }), 'Orla meets us at the tea house.', says('Noted.'));
  await x.wait(1);
  const [fact] = x.rows();
  assert.equal(fact?.scope, 'space:personal');
  const day = 'bots/primary/journal/2026-01-05.md';
  const line = (space: string): string =>
    `- 10:00 [${space}] Orla is at the tea house. {src: msg_1; origin: owner}\n`;
  // Of a bot with two spaces it is nobody's.
  const none = '- Orla is at the tea house.\n';
  x.put({ [A]: note('Orla is at the tea house.'), [day]: `${line('personal')}${line('work')}${none}` });
  const { places } = await x.port('purger').card([fact.id], '');
  assert.equal(inHome(places).length, 2, 'both files are shown');
  await purge(x, [fact.id]);
  assert.equal(x.file(A), note('Orla is at the tea house.'));
  assert.equal(x.file(day), `${line('work')}${none}`);
  assert.match(notice(x), /still stand in the places that you left/);
});

test('purge.lines: a text runs from no field of a bot into the next', async (t) => {
  const { x } = await begin(t);
  x.bot('ada');
  const id = await said(x, 'Ada looks after the old boathouse at quokkatown.');
  const file = [
    'name: Tall Ada',
    'role: looks after the old boathouse at quokkatown and more',
    'spaces:',
    '  - work',
    '',
  ];
  x.put({ [BOT]: file.join('\n') });
  const { places, mayHold } = await x.port('purger').card([id], '');
  assert.deepEqual(inHome(places), []);
  assert.equal(inHome(mayHold).length, 2);
  await purge(x, [id]);
  assert.equal(x.file(BOT), file.join('\n'));
});

test('purge.repeated: in an older copy the note that the owner left as it was keeps the sentence', async (t) => {
  const { x, ledger } = await begin(t);
  const id = await said(x, KEY);
  x.put({ [A]: note(KEY, 'Mira paints.'), [B]: note('Eva bakes.', KEY) });
  const older = x.copy();
  const { places } = await x.port('purger').card([id], '');
  const a = homeRef(x.store.readTx(digests), A);
  assert.ok(places.some((i) => i.ref === a));
  await purge(x, [id, a]);
  const after = [note('Mira paints.'), note('Eva bakes.', KEY)];
  assert.deepEqual([x.file(A), x.file(B)], after);
  const [line] = ledger.purges();
  assert.ok(line !== undefined);

  await older();
  await x.port('purger').reapply(line);
  assert.deepEqual([x.file(A), x.file(B)], after);

  // A line of the ledger from before did not say in which file a line stood.
  await older();
  const without = line.digests.map((d) => d.replace(/^line:[0-9a-f]+\./, 'line:'));
  assert.notDeepEqual(without, line.digests);
  await x.port('purger').reapply({ ...line, digests: without });
  assert.deepEqual([x.file(A), x.file(B)], after);
});

test('purge.lines: of two notes that are the same to the letter only the ticked one loses the line', async (t) => {
  const { x } = await begin(t);
  const id = await said(x, KEY);
  const same = note(KEY, 'Mira paints.');
  x.put({ [A]: same, [B]: same });
  await purge(x, [id, homeRef(x.store.readTx(digests), A)]);
  assert.deepEqual([x.file(A), x.file(B)], [note('Mira paints.'), same]);
});

test('purge.passage: a passage that is named by itself goes out of its own note, and nothing beside it', async (t) => {
  const { x, ledger } = await begin(t);
  // The notice needs one to stand in.
  x.chat();
  const [before, other] = [
    note('# Keys', 'Eva bakes.', '', '# Door', KEY, 'It is blue.', '', '# Rest', 'Eva bakes.'),
    note(KEY, 'It is blue.'),
  ];
  x.put({ [A]: before, [B]: other });
  const older = x.copy();
  const ref = passage(x, A, 'spare key');
  const { places } = await x.port('purger').card([ref], '');
  assert.equal(inHome(places).length, 1, 'the other note is asked about');
  await purge(x, [ref]);
  const after = note('# Keys', 'Eva bakes.', '', '# Door', '', '# Rest', 'Eva bakes.');
  assert.deepEqual([x.file(A), x.file(B)], [after, other]);
  assert.match(notice(x), /still stand in the places that you left/);
  for await (const v of x.port('homeRepo').versions())
    if (v.path === A) assert.doesNotMatch(v.text, /spare key/);

  const [line] = ledger.purges();
  assert.ok(line !== undefined);
  await older();
  await x.port('purger').reapply(line);
  assert.deepEqual([x.file(A), x.file(B)], [after, other]);
});

test('purge.passage: of a journal it is the line, with its time', async (t) => {
  const { x } = await begin(t);
  const day = 'bots/primary/journal/2026-01-05.md';
  const line = (time: string, text: string): string => `- ${time} [work] ${text} {src: msg_1; origin: owner}`;
  const [one, two, three] = [
    line('10:00', 'Buy milk.'),
    line('11:00', 'Buy milk.'),
    line('12:00', 'Buy milk now.'),
  ];
  x.put({ [day]: `${[one, two, three].join('\n')}\n` });
  const ref = idOf(x, "SELECT id FROM chunks WHERE path = ? AND heading LIKE '%11:00'", day);
  await purge(x, [ref]);
  assert.equal(x.file(day), `${[one, three].join('\n')}\n`);
});

test('purge.passage: one that is a part of a line stays, and the notice says so', async (t) => {
  const { x } = await begin(t);
  // The notice needs one to stand in.
  x.chat();
  const long = Array.from({ length: 60 }, (_, i) => `Boat number ${i} lies in the harbour.`).join(' ');
  x.put({ [A]: note(long) });
  await purge(x, [passage(x, A, 'Boat number 0 ')]);
  assert.equal(x.file(A), note(long));
  assert.match(notice(x), /still stand in the places that you left/);
  assert.doesNotMatch(notice(x), /Purged from this Mac\./);
});
