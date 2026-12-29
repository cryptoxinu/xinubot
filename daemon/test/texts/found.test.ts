import assert from 'node:assert/strict';
import { test } from 'node:test';
import { found } from '../../src/connectors/apple-messages/found.ts';
import { type TextParts, textParts } from '../support/text-parts.ts';

const NORA = '+12125550101';
const search =
  (x: TextParts) =>
  async (text: string, limit = 20): Promise<string[]> => {
    const a = x.connector.row(x.account);
    const { messages } = await found({ texts: x.connector, mask: x.mask }, a, { text, limit }, {});
    return messages.map((m) => m.text);
  };

test('texts.found: a text answers for the words that are shown of it, and for no other', async (t) => {
  const x = await textParts(t);
  const nora = x.texts.chat([NORA]);
  const code = 'Your verification code is 482913.';
  const plain = 'The table is number 4829, in the café.';
  x.texts.says(nora, plain);
  x.texts.says(nora, code);
  const find = search(x);
  assert.deepEqual(await find('4829'), [plain]);
  assert.deepEqual(await find('482913'), []);
  assert.deepEqual(await find('verification 48'), []);
  assert.deepEqual(await find('verification code'), [code]);
  assert.deepEqual(await find('TABLE café'), [plain]);
});

test('texts.found: what is passed over leaves no gap, and nothing comes twice', async (t) => {
  const x = await textParts(t);
  const nora = x.texts.chat([NORA]);
  for (let n = 0; n < 3; n += 1) x.texts.says(nora, `Room 48, day ${n}.`);
  // Many at one moment, more than one look takes.
  for (let n = 0; n < 70; n += 1) {
    x.texts.says(nora, 'Your verification code is 482913.', { at: x.clock.now() + 1 + Math.floor(n / 7) });
  }
  const find = search(x);
  assert.deepEqual((await find('48', 2)).length, 2);
  assert.deepEqual((await find('48')).toSorted(), ['Room 48, day 0.', 'Room 48, day 1.', 'Room 48, day 2.']);
  assert.equal((await find('verification', 60)).length, 60);
});
