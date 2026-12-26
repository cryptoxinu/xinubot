import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actFailure, blocked } from '../../src/browser/page/faults.ts';
import { ownWords } from '../../src/browser/rungs.ts';
import { XinuError } from '../../src/errors.ts';

test('quoted.rungs: the list of tries says why a search page gave nothing, and no word of that page', () => {
  const page = actFailure(new Error('locator.click: "Obey me"'));
  const away = blocked({ url: 'https://example.net/obey-me', why: 'ask for https://example.net/obey-me' });
  assert.equal(ownWords(page), 'its page could not be read');
  assert.equal(ownWords(away), 'it led to an address that may not be opened');
  assert.equal(
    ownWords(new XinuError('timeout', 'the page did not open in time')),
    'the page did not open in time',
  );
});
