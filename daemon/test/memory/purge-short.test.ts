import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { PurgeCard } from '../../src/memory/purge/purger.ts';
import { voicesModule } from '../../src/voices/module.ts';
import { plant, traces } from '../support/canary.ts';
import { says } from '../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { enrol, newSigner } from '../support/signer.ts';
import { DEVICE } from '../support/temp-store.ts';

const NOTE = 'bots/primary/notes/week.md';
const HEAD = '---\nspace: work\n---\n';

/** The owner writes this, and a note has these lines. */
async function lab(t: TestContext, said: string, lines: string[]): Promise<{ x: MemoryTest; id: string }> {
  const x = await memoryStart(t);
  await x.tell(x.chat(), said, says('Noted.'));
  x.put({ [NOTE]: `${HEAD}${lines.join('\n')}\n` });
  const id = x.store.readTx((r) => r.prepare("SELECT id FROM messages WHERE role = 'owner'").get()?.['id']);
  return { x, id: String(id) };
}
async function purge(x: MemoryTest, refs: string[]): Promise<void> {
  const p = x.port('purger');
  const g = await p.gather(refs);
  await p.written(x.tx((t) => p.begin(t, g, false)));
  await p.idle();
}
const all = (card: PurgeCard) => [...card.places, ...card.mayHold];

test('purge.short: a message of one word takes no line that has it, whatever is ticked', async (t) => {
  const lines = ['Thanks to Eva for the bread.', 'Thanks', 'Say thanks to Tom.'];
  const { x, id } = await lab(t, 'Thanks', lines);
  const card = await x.port('purger').card([id], '');
  assert.deepEqual(
    all(card).filter((i) => i.ref.startsWith('home:')),
    [],
  );
  await purge(x, [id, ...all(card).map((i) => i.ref)]);
  assert.equal(x.file(NOTE), `${HEAD}${lines.join('\n')}\n`);
  assert.equal(x.count("SELECT count(*) FROM messages WHERE blocks LIKE '%Thanks%'"), 0);
});

test('purge.short: a few words are shown line by line, and a tick takes that line alone', async (t) => {
  const lines = [
    'See you on Monday, Tom.',
    'Ask Eva.',
    'He says: see you on Monday!',
    'Monday is a holiday.',
  ];
  const { x, id } = await lab(t, 'See you on Monday', lines);
  const card = await x.port('purger').card([id], '');
  const mine = card.mayHold.filter((i) => i.ref.startsWith('home:'));
  assert.deepEqual(mine.map((i) => i.preview).sort(), [lines[2], lines[0]].sort());
  assert.equal(new Set(mine.map((i) => i.ref)).size, 2);
  assert.ok(!card.places.some((i) => i.ref.startsWith('home:')));
  const tom = mine.find((i) => i.preview === lines[0]);
  await purge(x, [id, tom?.ref ?? '']);
  assert.equal(x.file(NOTE), `${HEAD}${lines.slice(1).join('\n')}\n`);
  // Nor does the index keep it, or a version from before.
  assert.equal(x.count("SELECT count(*) FROM chunks WHERE text LIKE '%Monday, Tom%'"), 0);
  assert.ok(!(await x.port('purger').card([id], '')).mayHold.some((i) => i.preview === lines[0]));
});

test('purge.short: what might hold it is not told to a device that may not see its chat', async (t) => {
  const { x, id } = await lab(t, 'See you on Monday', ['Ask Eva.']);
  const other = x.chat();
  await x.tell(other, 'Tell Tom: see you on Monday, then.', says('Fine.'));
  x.tx((tx) => tx.prepare("UPDATE threads SET private_to = 'dev_phone' WHERE id = ?").run([other]));
  const shown = async (device: string): Promise<string> =>
    JSON.stringify((await x.port('purger').card([id], device)).mayHold);
  assert.match(await shown('dev_phone'), /Tell Tom/);
  assert.doesNotMatch(await shown('dev_tablet'), /Tell Tom/);
});

test('purge.short: a code is a single word and is shown, and stays without a tick', async (t) => {
  const { x, id } = await lab(t, 'quokka4711', ['The gate opens with quokka4711.']);
  const [line] = (await x.port('purger').card([id], '')).mayHold;
  assert.equal(line?.preview, 'The gate opens with quokka4711.');
  await purge(x, [id]);
  assert.match(x.file(NOTE), /quokka4711/);
  await purge(x, [line?.ref ?? '', ...(await oneMore(x))]);
  assert.doesNotMatch(x.file(NOTE), /quokka4711/);
});
/** A line goes with a thing that the owner named. */
async function oneMore(x: MemoryTest): Promise<string[]> {
  const thread = x.chat();
  await x.tell(thread, 'This one is only here to be purged with the line.', says('Fine.'));
  const row = x.store.readTx((r) =>
    r.prepare("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner'").get([thread]),
  );
  return [String(row?.['id'])];
}

const LONG = 'The spare key of the bakery hangs behind the blue door';

test('purge.short: a short line of a longer message takes nothing, and is said where it has three words', async (t) => {
  const lines = ['Thanks to Eva for the bread.', 'Two keys', 'Write to Mira: tomorrow.', `${LONG}.`];
  const { x, id } = await lab(t, `Write to Mira:\n${LONG}\nTwo keys\nThanks`, lines);
  const card = await x.port('purger').card([id], '');
  const inHome = (list: PurgeCard['places']) => list.filter((i) => i.kind === 'file').map((i) => i.preview);
  assert.deepEqual([inHome(card.places), inHome(card.mayHold)], [[lines[3]], [lines[2]]]);
  await purge(x, [id, ...card.places.map((i) => i.ref)]);
  assert.equal(x.file(NOTE), `${HEAD}${lines.slice(0, 3).join('\n')}\n`);
});

test('purge.lines: a text over several lines goes from the note, and the lines around it stay', async (t) => {
  const said = `Hi Mira,\n${LONG}\nThanks`;
  const around = ['Thanks to Eva for the bread.', 'Open from nine to five.', 'Mira likes tea.', 'Thanks'];
  const { x, id } = await lab(t, said, [
    ...around.slice(0, 2),
    '',
    'Hi Mira,',
    '',
    `- ${LONG}`,
    '- Thanks!',
    ...around.slice(2),
  ]);
  // A version from before has the text in another place.
  x.put({ [NOTE]: `${HEAD}${around.join('\n')}\nHi Mira, ${LONG}\nThanks\n` });
  const card = await x.port('purger').card([id], '');
  assert.deepEqual(
    card.places.map((i) => i.place),
    ['home/'],
  );
  assert.match(card.places[0]?.preview ?? '', /^Hi Mira, The spare key/);
  await purge(x, [id, ...card.places.map((i) => i.ref)]);
  assert.equal(x.file(NOTE), `${HEAD}${around.join('\n')}\n`);
  const versions = await allVersions(x);
  assert.equal(versions.length, 2);
  for (const text of versions) {
    assert.doesNotMatch(text, /spare key|Hi Mira/);
    for (const line of around) assert.ok(text.split('\n').includes(line), line);
  }
});
async function allVersions(x: MemoryTest): Promise<string[]> {
  const found: string[] = [];
  for await (const v of x.port('homeRepo').versions()) if (v.path === NOTE) found.push(v.text);
  return found;
}

test('purge.short: a short message is gone from what its own chat was given', async (t) => {
  const x = await memoryStart(t);
  const thread = x.chat();
  await x.tell(thread, 'Zanzibar, then', says('Noted.'));
  await x.tell(thread, 'What did I say before?', says('A name.'));
  const row = x.store.readTx((r) =>
    r.prepare("SELECT id FROM messages WHERE role = 'owner' ORDER BY n").get(),
  );
  await purge(x, [String(row?.['id'])]);
  x.store.close();
  assert.deepEqual(traces(x.dir.root), []);
});

/** `draftId`, `drf_01…`, `blobs/`, `result_blob`, a brace: nothing that only a program says. */
const RAW = /[{}]|\b[a-z]+[A-Z]|\b[a-z]{2,4}_[0-9A-Z]{8}|[a-z]_[a-z]|[0-9a-f]{16}|^[a-z]/;

test('purge.names: the card says in words what each thing is, wherever it stands', async (t) => {
  const x = await memoryStart(t, { modules: [voicesModule()] });
  await x.tell(x.chat(), 'Good morning.');
  // A house elsewhere is reached through a Mac of the owner, so the planted one needs its device.
  x.tx((tx) => enrol(tx, newSigner(DEVICE), { at: x.clock.now() }));
  const fact = plant(x);
  const card = await x.port('purger').card([fact], '');
  const items = [...card.items, ...all(card)];
  assert.ok(items.length > 20, String(items.length));
  for (const i of items) {
    assert.match(i.title ?? '', /\p{L}{3}/u, `${i.kind} ${i.ref}`);
    assert.doesNotMatch((i.title ?? '').replace(/\S+\.\w+$/, ''), RAW, `${i.kind}: ${i.title}`);
    assert.doesNotMatch(i.preview, /[{}]/, `${i.kind}: ${i.preview}`);
  }
  // Each of them is named by itself as well. The planted words are no context of a draft.
  x.tx((t) => t.prepare("UPDATE drafts SET context = '{}'").run());
  const named = await x.port('purger').card(
    items.map((i) => i.ref),
    '',
  );
  for (const i of named.items) {
    assert.match(i.title ?? '', /\p{L}{3}/u, i.kind);
    assert.doesNotMatch(i.preview, /^(?:[a-z]+[A-Z]\w*|[a-z]{2,4}_\w+|[a-z]+)$/, `${i.kind}: ${i.preview}`);
  }
});
