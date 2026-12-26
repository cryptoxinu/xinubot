import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBot } from '../../src/bots/bot-file.ts';
import { botWithout, textsOfBot } from '../../src/memory/purge/bot-doc.ts';
import { says } from '../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { crashAt } from '../support/race.ts';

const BOT = 'bots/ada/BOT.yaml';
const SAID = 'the old boathouse at quokkatown';
const file = (...lines: string[]): string => [...lines, 'spaces:', '  - work', ''].join('\n');

/** The owner said it, and wrote it into the file of a bot, which then got another version. */
async function told(x: MemoryTest, ...lines: string[]): Promise<string> {
  x.bot('ada');
  await x.tell(x.chat(), SAID, says('Noted.'));
  x.put({ [BOT]: file(...lines) });
  x.put({ [BOT]: file(...lines, 'attention:', '  most: card') });
  return x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE role = 'owner' ORDER BY n").get()?.['id']),
  );
}
/** What the owner ticks on the card of that message, in `home/`. */
const ticked = async (x: MemoryTest, message: string): Promise<string[]> =>
  (await x.port('purger').card([message], '')).places.flatMap((p) => (p.place === 'home/' ? [p.ref] : []));
async function record(x: MemoryTest, refs: string[]): Promise<void> {
  const g = await x.port('purger').gather(refs);
  x.tx((t) => x.port('purger').begin(t, g, false));
}
async function versions(x: MemoryTest): Promise<string[]> {
  const found: string[] = [];
  for await (const { path, text } of x.port('homeRepo').versions()) if (path === BOT) found.push(text);
  return found;
}

test('purge.bot_by_words: a bot that is called or described by the words of a message loses them and still opens', async (t) => {
  const x = await memoryStart(t);
  const message = await told(
    x,
    '# Ada looks after the old boathouse at quokkatown.',
    'name: The old boathouse at Quokkatown',
    'role: Rents the old boathouse at quokkatown',
    'voice:',
    '  conversation: calm # mine',
  );
  const places = await ticked(x, message);
  assert.equal(places.length, 1);
  await record(x, [message, ...places]);
  await x.port('purger').resume();

  const now = x.file(BOT);
  const { file: bot, says: rights } = readBot(now);
  assert.deepEqual(
    [bot.name, bot.role, bot.voice, bot.attention, rights.spaces],
    ['ada', '', 'calm', { most: 'card' }, ['work']],
  );
  assert.match(now, /calm # mine/);
  // It went through the writer that checks, as a change of its own.
  const [last] = await x.port('homeRepo').history(BOT, 1);
  assert.deepEqual([last?.verb, last?.actor], ['forget', 'system:purge']);
  const all = await versions(x);
  assert.ok(all.length >= 3);
  for (const text of all) {
    assert.doesNotMatch(text, /quokkatown/i);
    assert.ok(readBot(text).file.name !== '');
  }
});

test('purge.bot_by_words: a value with a short text is offered by itself, and ticked it goes without cutting a line', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  await x.tell(x.chat(), 'Gone to quokkatown', says('Noted.'));
  x.put({ [BOT]: file('name: Ada', 'role: "Is gone to', '  quokkatown now"') });
  const message = x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE role = 'owner'").get()?.['id']),
  );
  const { places, mayHold } = await x.port('purger').card([message], '');
  assert.ok(!places.some((p) => p.place === 'home/'));
  const refs = mayHold.flatMap((p) => (p.place === 'home/' ? [p.ref] : []));
  assert.equal(refs.length, 1);
  await record(x, [message, ...refs]);
  await x.port('purger').resume();
  assert.equal(x.file(BOT), file('name: Ada'));
  for (const text of await versions(x)) assert.doesNotMatch(text, /quokkatown/i);
});

test('purge.bot_by_words: a daemon that dies between the new file and the new history ends both when it starts', async (t) => {
  const x = await memoryStart(t);
  const message = await told(x, 'name: The old boathouse at Quokkatown');
  await record(x, [message, ...(await ticked(x, message))]);
  await crashAt(
    'purge_after_undo',
    () => x.port('purger').resume(),
    () => x.crash(),
  );
  await x.port('purger').resume();
  assert.equal(readBot(x.file(BOT)).file.name, 'ada');
  for (const text of await versions(x)) assert.doesNotMatch(text, /quokkatown/i);
});

test('purge.bot_by_words: only what holds the words goes, however the file is written', () => {
  const goes = (text: string): boolean => /quokkatown/i.test(text);
  const left = (text: string): string => botWithout(BOT, text, goes);
  // All of it in one line, or one value in two.
  const flow = '{ name: Ada, role: Knows quokkatown, spaces: [work], voice: { conversation: calm } }\n';
  assert.deepEqual(readBot(left(flow)).file, readBot('{ name: Ada, voice: { conversation: calm } }').file);
  const folded = file('name: Ada', 'role: "Knows', '  quokkatown well"', 'mode: ask');
  assert.equal(left(folded), file('name: Ada', 'mode: ask'));
  // A list goes as one value, and what stands beside it stays.
  const models = file(
    'name: Ada',
    'model:',
    '  primary: a/one',
    '  fallback:',
    '    - a/two',
    '    - b/quokkatown',
  );
  assert.equal(left(models), file('name: Ada', 'model:', '  primary: a/one'));
  // What the owner has signed is neither offered nor changed.
  const signed = 'name: Ada\nspaces:\n  - quokkatown # quokkatown\n';
  assert.deepEqual(textsOfBot(signed), ['Ada', 'quokkatown']);
  assert.deepEqual(readBot(left(signed)).says.spaces, ['quokkatown']);
  assert.doesNotMatch(left(signed), /#/);
  // An old version that nobody can read has nothing but its name afterwards.
  assert.equal(left('name: [quokkatown\n'), 'name: "ada"\n');
  assert.equal(left(file('name: Ada # x')), file('name: Ada # x'), 'every byte of another one stays');
});
