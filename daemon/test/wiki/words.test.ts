import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saidToWiki } from '../../src/wiki/talk.ts';

test('words.wiki: a sentence that is a word to the wiki, and those that only speak of one', () => {
  assert.deepEqual(saidToWiki('Start a page on Harbor.'), { do: 'start', name: 'Harbor' });
  assert.deepEqual(saidToWiki('Can you please start a wiki page about "Blue Boat", please?'), {
    ...{ do: 'start', name: 'Blue Boat' },
  });
  assert.deepEqual(saidToWiki('Harbor is also called H2'), { do: 'name', page: 'Harbor', name: 'H2' });
  assert.deepEqual(saidToWiki('Keep a wiki for Work'), { do: 'keep', space: 'work' });
  assert.deepEqual(saidToWiki('Add this to the wiki, on the Harbor page.'), {
    ...{ do: 'add', rest: ', on the Harbor page.' },
  });
  for (const words of [
    ...['Do not add this to the wiki', 'Do you want to add this to the wiki?', 'What does the wiki say?'],
    ...['Start a page on Harbor. Then write to Dana.', 'She said: start a page on Harbor', 'Start a page on'],
    'Add this to the wikipedia article',
  ])
    assert.equal(saidToWiki(words), null, words);
});
