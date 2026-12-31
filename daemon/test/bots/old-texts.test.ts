import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, MessageBlock } from '@xinu/proto';
import { carried, oldTextsIn, piecesOf } from '../../src/bots/designer/old-texts.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import { type DesignerLab, designerLab } from '../support/designer-lab.ts';
import { type AtWork, rest } from '../support/engine-start.ts';

const HARBOUR =
  'You are Harbour Guide, the bot for everything about the boat.\n\nAsk for the tide before you plan.\nNever book a berth by yourself.';
const plain = (text: string): string => text;

test('old_text.read: a text is one bot, a file can hold several, and nobody guesses at the rest', () => {
  assert.deepEqual(oldTextsIn(HARBOUR), [{ title: 'Harbour Guide', text: HARBOUR }]);
  const other = {
    name: 'Letters',
    instructions: 'Writes letters for me, short and friendly, and never sends one.',
  };
  const file = { bots: [{ name: 'Harbour', system_prompt: HARBOUR }, other, { name: 'Empty' }] };
  assert.deepEqual(
    oldTextsIn(JSON.stringify(file), 'bots.json').map((x) => x.title),
    ['Harbour', 'Letters'],
  );
  assert.deepEqual(oldTextsIn('{"name":"x"}', 'bots.json'), []);
  assert.equal(oldTextsIn(`# Letters\n\n${other.instructions}`)[0]?.title, 'Letters');
  assert.equal(oldTextsIn(other.instructions, 'letter-writer.md')[0]?.title, 'letter-writer');
  // What the owner typed around it is the wish, and no word of the bot.
  const typed = `Bring this one over:\n${HARBOUR}`;
  const block = { type: 'text', text: typed, inputKind: 'typed', ranges: [{ start: 21, end: typed.length }] };
  assert.deepEqual(piecesOf([block as unknown as MessageBlock]), [{ text: HARBOUR }]);
});

test('old_text.carried: the words stay, what is too long goes into a note, and nothing hidden or secret comes along', () => {
  const { slug, recipe, notes } = carried({ title: 'Harbour Guide', text: HARBOUR }, plain);
  assert.deepEqual(
    [slug, recipe.profile.name, recipe.profile.soul],
    ['harbour-guide', 'Harbour Guide', HARBOUR],
  );
  assert.deepEqual([notes, recipe.tools, recipe.memory.notes], [[], [], []]);
  const long = `${HARBOUR}\n\n${'Look at the weather. '.repeat(120)}`;
  const cut = carried({ title: 'Harbour Guide', text: long }, plain);
  assert.equal(cut.recipe.profile.soul, HARBOUR);
  assert.equal(cut.recipe.memory.notes?.length, 1);
  const odd = carried({ title: '', text: `${HARBOUR}\u200B key-123` }, (text) =>
    text.replace('key-123', '[key]'),
  );
  assert.ok(!/\u200B|key-123/.test(JSON.stringify(odd.recipe)));
  assert.equal(odd.notes.length, 2);
  const marked = carried({ title: 'Harbour Guide', text: HARBOUR + '\uFE00\uFE0F ☀️' }, plain);
  assert.equal(marked.recipe.profile.soul, HARBOUR + ' ☀️');
  assert.equal(marked.notes.length, 1);
});

const bring = (x: DesignerLab, w: AtWork) =>
  x.call(w, 'tool_call', { op: 'call', name: 'bot_admin', operation: 'bring_over', args: {} });

test('old_text.made: the old bot is on a card with its own words, and one signature makes it', async (t) => {
  const x = await designerLab(t);
  refusedWith(await bring(x, await x.atWork()), 'not_found', /pasted or attached no text/);
  const typed = `Bring this one over:\n${HARBOUR}`;
  const w = await x.atWork();
  const ranges = [{ start: 21, end: typed.length, kind: 'pasted' as const }];
  x.tx((tx) => {
    const blocks: MessageBlock[] = [{ type: 'text', text: typed, inputKind: 'typed', ranges }];
    const said = { deviceId: x.phone.deviceId, clientOpId: 'old-text', threadId: w.run.threadId };
    tx.acceptOwnerMessage({ ...said, blocks });
  });
  const got = await bring(x, w);
  const [bot] = said(got)['bots'] as JsonObject[];
  assert.deepEqual([bot?.['slug'], bot?.['name']], ['harbour-guide', 'Harbour Guide'], words(got));
  assert.equal(got.labels?.untrusted, true);
  assert.ok(!x.bots().includes('harbour-guide'));
  const shown = await x.call(w, 'send_card', { op: 'file', path: bot?.['path'] as string });
  assert.notEqual(shown.isError, true, words(shown));
  await x.ask(w, shown, { slug: 'harbour-guide' });
  await x.answer(w);
  await rest();
  assert.equal(x.text('bots/harbour-guide/SOUL.md')?.trim(), HARBOUR);
});
