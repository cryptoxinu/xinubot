import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recognise } from '../../src/vault/recognise.ts';
import { FakeReader } from '../support/fake-reader.ts';
import { vaultLab } from '../support/vault-lab.ts';

const WORDS = 'walnut river candle orbit stable mango pencil frost ladder copper violin harbor'.split(' ');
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
  ])
    assert.deepEqual(recognise(text), [], text);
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
