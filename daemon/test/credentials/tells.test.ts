import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tells } from '../../src/credentials/fill.ts';

void test('fill.tells: a long value counts wherever it stands, and a short one only as a word of its own', () => {
  const long = 'canary 7312&Quill';
  assert.equal(tells(['x', `<b>${long}</b>`], [long]), true);
  assert.equal(tells([`/next?p=${encodeURIComponent(long)}`], [long]), true);
  assert.equal(tells([long.slice(0, -1)], [long]), false);
  for (const text of ['0815', 'Code: 0815.', '"0815"', 'a-0815-b'])
    assert.equal(tells([text], ['0815']), true, text);
  for (const text of ['108150', '0815€0815x', 'x0815']) {
    const isIn = /(?<![\p{L}\p{N}])0815(?![\p{L}\p{N}])/u.test(text);
    assert.equal(tells([text], ['0815']), isIn, text);
  }
  assert.equal(tells(['108150 points'], ['0815']), false, 'a number that holds it by chance');
  // What stands for something else in a pattern is taken as it is.
  assert.equal(tells(['say a+b now'], ['a+b']), true);
  assert.equal(tells(['say aab now'], ['a+b']), false);
  assert.equal(tells(['anything'], []), false);
});
