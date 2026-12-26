import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endOfWords } from '../../src/vault/doubt.ts';
import { recognise } from '../../src/vault/recognise.ts';

const values = (text: string): string[] =>
  recognise(text)
    .filter((f) => f.field === 'password')
    .map((f) => text.slice(f.start, f.end));

test('vault.asked: the mark that ends a question is no sign of the password in it (TK-37)', () => {
  for (const text of [
    'Can you update my password for https://point.me to kettledrum55?',
    'Atlas, can you update my password for https://point.me to kettledrum55?',
    'Hey Atlas could you change the password for https://point.me to kettledrum55?',
    'Can you check award fares on https://point.me, my new password is kettledrum55?',
    'Is my password for https://point.me still kettledrum55?',
    'Good morning! Did I change my password for https://point.me to kettledrum55?',
    'My password for https://point.me, is it kettledrum55?',
    'Ist mein Passwort für https://point.me kettledrum55?',
  ])
    assert.deepEqual(values(text), ['kettledrum55'], text);
});

test('vault.asked: a password that ends with the mark keeps it, whatever was asked before it', () => {
  for (const [text, value] of [
    ['My password for https://point.me is kettledrum55?', 'kettledrum55?'],
    ['Password for https://point.me: Kettle!drum55?', 'Kettle!drum55?'],
    ['Can you check my miles? My password for https://point.me is kettledrum55?', 'kettledrum55?'],
    ['Can you save this?\nmy password for https://point.me is kettledrum55?', 'kettledrum55?'],
    ['Can you update my password for https://point.me to kettledrum55??', 'kettledrum55?'],
    ['Can you change my password for https://point.me to "kettledrum55?"', 'kettledrum55?'],
  ] as const)
    assert.deepEqual(values(text), [value], text);
});

test('vault.asked: the mark is none of a password that the second reader names either (TK-37)', () => {
  for (const [text, named, value] of [
    ['Can you change my password for https://point.me to teapot kettle?', 'teapot kettle?', 'teapot kettle'],
    ['My password for https://point.me is teapot kettle?', 'teapot kettle?', 'teapot kettle?'],
  ] as const) {
    const start = text.indexOf(named);
    const found = {
      start,
      end: start + named.length,
      kind: 'login',
      field: 'password',
      by: 'reader',
    } as const;
    const { end } = endOfWords(text, found);
    assert.equal(text.slice(start, end), value);
  }
});
