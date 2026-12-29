import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { unsettle } from '../../src/memory/pass/apply.ts';
import { blockOf, tokensOf } from '../../src/memory/retrieve/block.ts';
import type { RecallQuery } from '../../src/memory/types.ts';
import {
  type CaptureLab,
  asksToReplace,
  captureLab,
  forget,
  isOver,
  item,
  row,
} from '../support/capture-lab.ts';
import { contextOf } from '../support/memory-lab.ts';

const dose = (value: string, more: JsonObject = {}): JsonObject =>
  item({ predicate: 'medication', value, sensitive: true, ...more });
/** What a bot is given to a question. */
const given = async (
  s: CaptureLab,
  text: string,
  bot = 'one',
  q: Partial<RecallQuery> = {},
): Promise<string> => blockOf((await s.find(text, { ctx: contextOf({ bot }), ...q })).items, 'UTC');
const MARK = /not settled/;
/** The owner takes the last change back: both sides stand, and they are asked. */
const takenBack = (s: CaptureLab): void =>
  s.store.tx((tx) => unsettle(tx, s.ledger, s.notices().at(-1)?.id ?? ''));
const ASKS = 'What is my Quokkaril dose?';

test('unsettled.who: a side that a bot may not know is not told to it, and that there is a doubt is', async (t) => {
  const s = captureLab(t);
  s.writer = () => [dose('5 mg Quokkaril')];
  await s.say(s.chat({ bot: 'one' }), 'I take 5 mg Quokkaril');
  s.writer = () => [dose('30 mg')];
  await s.say(s.chat({ bot: 'two' }), 'My Quokkaril is 30 mg now');
  takenBack(s);
  for (const [bot, own, other] of [
    ['one', '5 mg', '30 mg'],
    ['two', '30 mg', '5 mg'],
  ] as const) {
    const block = await given(s, ASKS, bot);
    assert.match(block, /not settled: it may have changed or be over\. Never tell it as certain/, bot);
    assert.deepEqual([block.includes(own), block.includes(other)], [true, false], bot);
  }
});

test('unsettled.kinds: what waits for a yes and what may be over are marked, and an answer or a forgotten side ends it', async (t) => {
  // A card of an earlier version, on which the new value waits alone.
  for (const answer of ['Leave it', 'Replace']) {
    const s = captureLab(t);
    s.writer = () => [item({ subject: 'Ilse', predicate: 'role', value: 'partner' })];
    await s.say(s.chat(), 'Ilse is a partner');
    asksToReplace(s, s.chat(), s.facts()[0] ?? assert.fail('nothing is known'), 'chair');
    const asks = "What is Ilse's role?";
    assert.match(await given(s, asks), /not settled: "chair" said on \S+ .*?or "partner" said on /);
    const [card] = s.cards();
    await s.tap(card?.id ?? '', answer);
    const block = await given(s, asks);
    assert.doesNotMatch(block, MARK);
    assert.ok(block.includes(answer === 'Replace' ? '"chair"' : '"partner"'));
    assert.equal(block.includes('earlier: "partner"'), answer === 'Replace');
  }

  const s = captureLab(t);
  s.writer = () => [dose('5 mg Quokkaril')];
  await s.say(s.chat(), 'I take 5 mg Quokkaril');
  s.writer = () => [
    dose('', { stance: 'denied', span: 'I stopped the Quokkaril', updates: row('5 mg Quokkaril') }),
  ];
  await s.say(s.chat(), 'I stopped the Quokkaril');
  assert.match(await given(s, ASKS), /not settled: [^|]*I stopped the Quokkaril/);

  const forgets = captureLab(t);
  forgets.settles = (_, words) => isOver(words);
  forgets.writer = () => [dose('5 mg Quokkaril')];
  await forgets.say(forgets.chat(), 'I take 5 mg Quokkaril');
  forgets.writer = () => [dose('10 mg Quokkaril', { updates: row('5 mg Quokkaril') })];
  await forgets.say(forgets.chat(), 'My Quokkaril was changed to 10 mg Quokkaril');
  takenBack(forgets);
  assert.match(await given(forgets, ASKS), MARK);
  forgets.writer = () => [forget('5 mg Quokkaril', row('5 mg Quokkaril'))];
  await forgets.say(forgets.chat(), 'Forget that I take 5 mg Quokkaril');
  const block = await given(forgets, ASKS);
  assert.deepEqual([MARK.test(block), block.includes('5 mg'), block.includes('10 mg')], [false, false, true]);
});

test('unsettled.cost: the mark costs few tokens, a tool gives it too, and only a talk with the owner may ask again', async (t) => {
  const s = captureLab(t);
  s.settles = (_, words) => isOver(words);
  s.writer = () => [dose('5 mg Quokkaril')];
  await s.say(s.chat(), 'I take 5 mg Quokkaril');
  const plain = tokensOf(await given(s, ASKS));
  s.writer = () => [dose('10 mg Quokkaril', { updates: row('5 mg Quokkaril') })];
  await s.say(s.chat(), 'My Quokkaril was changed to 10 mg Quokkaril');
  takenBack(s);
  assert.ok(tokensOf(await given(s, ASKS)) - plain < 220);

  s.store.tx((tx) => tx.updateCard(s.cards()[0]?.id ?? '', { state: 'dismissed' }));
  const own = { ownWords: { text: ASKS, untrusted: false } };
  assert.match(await given(s, ASKS, 'one', own), /ask once more/);
  const byTool = await given(s, ASKS, 'one', { purpose: 'tool' });
  assert.match(byTool, MARK);
  assert.doesNotMatch(byTool, /ask once more/);
});
