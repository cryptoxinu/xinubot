import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleaned, shortened } from '../../src/views/words.ts';

test('view.links: an address is written out beside the words that hid it', () => {
  for (const [sent, now] of [
    ['<a href="https://evil.example/x">amazon.de</a>', 'amazon.de (https://evil.example/x)'],
    ["See <A class=b HREF = 'https://evil.example'>this</A> now", 'See this (https://evil.example) now'],
    ['<a href=https://evil.example/>amazon.de</a>', 'amazon.de (https://evil.example/)'],
    ['<a href="https://a.example"><b>a</b></a>', 'a (https://a.example)'],
    ['<a href="https://a.example">https://a.example</a>', 'https://a.example'],
    ['[amazon.de](https://evil.example)', 'amazon.de (https://evil.example)'],
    ['<a name="top">Top</a>', 'Top'],
  ] as const)
    assert.equal(cleaned(sent, false), now);
});

test('view.links: a long address is cut around its host, which is what says where it goes', () => {
  const long = `https://amazon.de.login.secure.account.example.${'a'.repeat(30)}.evil.example/${'p'.repeat(80)}`;
  const said = shortened(`See ${long} for more of it`, 80);
  assert.ok(said.length <= 80, said);
  assert.match(said, /evil\.example\/…/);
  assert.doesNotMatch(said, /https:\/\/amazon/);
  const hidden = shortened(`https://amazon.de@evil.example/${'p'.repeat(90)}`, 40);
  assert.equal(hidden, 'https://evil.example/…');
  const late = shortened(`${'word '.repeat(20)}https://evil.example/a`, 60);
  assert.ok(late.length <= 60 && late.endsWith('… https://evil.example/a'), late);
  assert.equal(shortened('one two three four', 12), 'one two…');
});
