import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type BotRemoved, onBotRemoved } from '../../src/bots/ends.ts';
import { givenParts } from '../../src/prompt/parts.ts';
import { RECIPE, botsStart } from '../support/bots-start.ts';
import { codeIs } from '../support/temp-store.ts';

test('bot.house_is_kept: no bot has the name, and the folder of the house is left alone', async (t) => {
  const b = await botsStart(t);
  await assert.rejects(b.bring(RECIPE, 'house'), codeIs('invalid_argument'));
  const w = await b.atWork({ thread: b.thread('work', 'primary') });
  await assert.rejects(
    b.create(w, { slug: 'house', spaces: ['work'], name: 'House', soul: 'x\n', reason: 'Asked' }, null),
    codeIs('invalid_argument'),
  );
  await b.made('house-plants');

  const before = b.commits();
  b.write('house/map.yaml', 'rooms: [hall]\n');
  b.write('bots/house/BOT.yaml', 'name: House\n');
  await b.crash();
  assert.equal(readFileSync(join(b.root, 'house/map.yaml'), 'utf8'), 'rooms: [hall]\n');
  assert.deepEqual([b.commits(), b.proposals()], [before, []]);
  assert.ok(!b.read((r) => b.port('roster').list(r)).some((x) => x.slug === 'house'));
  const told = b.read((r) => r.prepare("SELECT body FROM cards WHERE kind = 'notice'").all([]));
  assert.ok(!told.some((c) => String(c['body']).includes('map.yaml')));
});

test('bot.removed_is_told: in the transaction that removes it', async (t) => {
  const told: BotRemoved[] = [];
  let fails = false;
  const b = await botsStart(t, () => {
    onBotRemoved((tx, e) => {
      assert.equal(b.port('roster').find(tx, e.slug), null);
      if (fails) throw new Error('not now');
      told.push(e);
    });
  });
  await b.made('ada', { spaces: ['work', 'personal'] });
  const remove = () =>
    b.route('DELETE /bots/{slug}', { params: { slug: 'ada' }, body: { keepKnowledge: false } });
  fails = true;
  await assert.rejects(remove(), /not now/);
  assert.ok(existsSync(join(b.root, 'bots/ada/BOT.yaml')));
  assert.deepEqual(b.read((r) => b.port('roster').find(r, 'ada'))?.rights.spaces, ['work', 'personal']);
  fails = false;
  await remove();
  assert.deepEqual(told, [{ slug: 'ada', spaces: ['work', 'personal'] }]);
});

test('bot.unknown_tool: a list keeps the name of a tool that is not there', async (t) => {
  const b = await botsStart(t);
  await b.made('ada', { recipe: { tools: ['fixture_send', 'lamp.set'] } });
  b.item('bot_permission', 'ada.tools.pinned', ['lamp']);
  const bot = b.read((r) => b.port('roster').find(r, 'ada'));
  assert.deepEqual([bot?.state, bot?.rights.allow], ['active', ['fixture_send', 'lamp.set']]);
  assert.match(b.text('bots/ada/BOT.yaml') ?? '', /lamp\.set/);
  const tools = givenParts.get('tools.pinned') as ((slug: string) => unknown) | undefined;
  assert.ok(tools !== undefined);
  assert.deepEqual(await tools('ada'), { pinned: [] });
});
