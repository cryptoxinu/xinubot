import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recognise } from '../../src/vault/recognise.ts';
import { mayBeOfAList } from '../../src/vault/word-list.ts';
import { suspect } from '../../src/vault/suspect.ts';
import { FakeReader } from '../support/fake-reader.ts';
import { until } from '../support/model-lab.ts';
import { vaultLab } from '../support/vault-lab.ts';

const WORDS = 'walnut river candle orbit stable mango pencil frost ladder copper violin harbor'.split(' ');
const TWENTY_FOUR = [
  ...WORDS,
  ...'marble saddle trumpet velvet anchor basket cactus dolphin engine fabric galaxy hammer'.split(' '),
];
const numbered = (sep: string, sign: string): string => WORDS.map((w, i) => `${i + 1}${sign} ${w}`).join(sep);

test('intake.word_list: of a list of recovery words all of them go, however they are written', () => {
  for (const [lead, list] of [
    ['my recovery words are ', WORDS.join(' ')],
    ['wallet words ', `${WORDS.slice(0, 11).join(', ')} and harbor`],
    ['seed phrase: ', numbered(' ', '.')],
    ['seed phrase\n', numbered('\n', '')],
    ['recovery phrase ', `${WORDS.slice(0, 6).join(' ')} / ${WORDS.slice(6).join(' ')}`],
    ['the wallet words. first ', `${WORDS.slice(0, 6).join(' ')}. second row ${WORDS.slice(6).join(' ')}`],
    ['the words for my wallet: ', WORDS.join(' ')],
    ['metamask: ', WORDS.join(' ')],
    // The short name is enough for a whole one (LC-33).
    ['seed: ', WORDS.join(' ')],
    ['the seed is ', WORDS.join(' ')],
    ['my seed ', numbered(' ', '.')],
    ['trezor seed\n', numbered('\n', '')],
    ['mnemonic = ', WORDS.join(', ')],
    ['backup: ', WORDS.join(' ')],
    ['recovery: ', [...WORDS, 'marble', 'saddle', 'trumpet'].join(' ')],
    ['ok the seed: ', TWENTY_FOUR.join(' ')],
    ['la semilla es ', WORDS.join(' ')],
  ] as const) {
    const text = lead + list;
    assert.deepEqual(
      recognise(text).map((f) => [f.kind, text.slice(f.start, f.end)]),
      [['recovery', list]],
      text,
    );
  }
  for (const text of [
    'shopping: eggs milk bread butter cheese apples pears onions garlic rice pasta beans',
    'the recovery words are on a card in the drawer next to the window, please do not throw it away',
    'the seed phrase opens it. After the restart two more turns record the recovery, then wait 4 quiet minutes and send one more',
    'my wallet is gone, i need passport photo, new cards, coffee, bread, butter, apples, milk',
    'seed list: tomato basil carrot onion lettuce radish spinach pepper squash fennel parsley thyme',
    'the seed is in the shed, water it twice a week and move it to the window once it is warm',
    'backup went fine, photos music videos mail notes plans taxes house school garden family pets',
  ])
    assert.deepEqual(recognise(text), [], text);
});

test('intake.word_list: a part of a list, and a list that nothing names, go to the reader and stay back until then (LC-33)', async (t) => {
  for (const text of [
    `seed first half: ${WORDS.slice(0, 6).join(' ')}`,
    `the seed starts with ${WORDS.slice(0, 4).join(' ')}`,
    `recovery words 1 to 4: ${WORDS.slice(0, 4).join(' ')}`,
    `write this down ${WORDS.join(' ')}`,
  ])
    assert.equal(suspect(text), true, text);
  for (const text of ['the seed is up, water it', 'eggs milk bread butter cheese apples'])
    assert.equal(suspect(text), false, text);

  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const answer = reader.waits();
  const sent = x.say(x.g.thread(), `seed first half: ${WORDS.slice(0, 6).join(' ')}`);
  await until('the reader is asked', () => reader.asked.length === 1);
  await x.g.clock.advance(2_000);
  const { messageId } = await sent;
  assert.doesNotMatch(x.database(), /walnut|mango/);
  answer(`recovery words => ${WORDS.slice(0, 6).join(' ')}`);
  await until('it is read', () => !x.text(messageId).includes('Held back'));
  assert.match(x.text(messageId), /^seed first half: \[vault: [^\]]+\]$/);
  assert.doesNotMatch(x.database(), /walnut|mango/);
});

test('intake.word_list: links, amounts and numbered instructions are not rows of words', () => {
  const links = ['one', 'two', 'three'].map((s) => 'https://example.org/' + s).join(' ');
  const steps = Array.from({ length: 16 }, (_, i) => `read part ${i + 1}`).join(', ');
  const limits = 'check train times, never more than 10 hours, never above thirty dollars, nothing extra';
  for (const text of [links, steps, limits]) assert.deepEqual(mayBeOfAList(text), [], text);
  for (const list of [
    WORDS.join(' '),
    numbered(', ', '.'),
    numbered(' ', ''),
    numbered(' ', '').replace('river', 'foot'),
  ]) {
    const text = `${links} ${list} ${links}`;
    assert.deepEqual(
      mayBeOfAList(text).map(({ start, end }) => text.slice(start, end)),
      [list],
    );
  }
});

test('intake.word_list: when the reader names some of the words, the others go with them', async (t) => {
  const reader = new FakeReader();
  reader.sure = (_, piece) => (/walnut|orbit|frost/.test(piece) ? 1 : 0);
  const x = await vaultLab(t, { reader });
  reader.answer = () => 'recovery words => walnut river candle\nrecovery words => frost ladder';
  const { messageId } = await x.say(x.g.thread(), `keep the login words safe: ${WORDS.join(' ')}`);
  assert.doesNotMatch(x.text(messageId), new RegExp(WORDS.join('|')));
});

test('intake.word_list: the figures of a card that is said are no list, and the word behind them stays', async (t) => {
  const x = await vaultLab(t, { reader: new FakeReader(() => 'card => oh nine twenty nine') });
  const card = 'four one one one, one one one one, one one one one, one one one one';
  const { messageId } = await x.say(x.g.thread(), `the card is ${card} expires oh nine twenty nine`);
  assert.match(x.text(messageId), /^the card is \[vault: Visa ending 1111\] expires \[vault: /);
});
