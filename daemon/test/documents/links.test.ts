import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Origin } from '@xinu/proto';
import { short } from '../../src/documents/answer.ts';
import { documentLinks } from '../../src/documents/links.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const linksIn = (said: JsonObject, text?: string, origin: Origin = 'untrusted'): string[] =>
  documentLinks({
    ...{ tool: 'doc', operation: 'read', args: {} },
    result: {
      ...{ isError: false, origin, labels: NO_LABELS },
      content: [JSON.stringify(said), ...(text === undefined ? [] : [text])].map((t) => ({
        type: 'text',
        text: t,
      })),
    },
  }).map((l) => l.url);
const [ONE, TWO] = ['https://one.example/a', 'https://two.example/b'];

test('links.place: a file outside the workspace or one that the owner sent gives its addresses, one of a bot gives none', () => {
  const text = `[p. 1] See ${ONE}.`;
  assert.deepEqual(linksIn({ path: '/Users/example/a.pdf' }, text), [ONE]);
  assert.deepEqual(linksIn({ name: 'a.pdf', account: 'acc_1', fileId: 'abc' }, text), [ONE]);
  assert.deepEqual(linksIn({ path: 'files/in/a.pdf' }, text, 'owner'), [ONE]);
  assert.deepEqual(linksIn({ path: 'files/a.pdf' }, text), []);
  assert.deepEqual(linksIn({ path: 'files/a.pdf' }, text, 'agent'), []);
  assert.deepEqual(linksIn({}, text), []);
});

test('links.words: only what stood in the file counts, and no word that the model has cut', () => {
  const path = '/Users/example/a.xlsx';
  const cell = { ref: 'A2', value: ONE, shown: ONE, formula: `=HYPERLINK("${TWO}","Two")`, status: 'ok' };
  assert.deepEqual([...new Set(linksIn({ path, columns: ['Page'], rows: [[cell]] }))], [ONE, TWO]);
  assert.deepEqual(linksIn({ path, hits: [{ ...cell, formula: '' }] }), [ONE, ONE]);
  assert.deepEqual(linksIn({ path, outline: [{ level: 1, text: ONE, at: 'p1' }] }), [ONE]);
  assert.deepEqual(linksIn({ path, sheets: [{ tables: [{ columns: [{ name: TWO }] }] }] }), [TWO]);
  assert.deepEqual(linksIn({ path, columns: [ONE], units: { [ONE]: 'EUR' }, notes: [ONE], rows: [] }), []);
  assert.deepEqual(linksIn({ path, nextOffset: 7 }, `${ONE} and ${TWO.slice(0, -3)}`), [ONE]);
  // A long cell is cut in an answer, and half an address at the cut is another address.
  const long = `See ${ONE} ${'and so on '.repeat(400)}`;
  const stood = short(`${long}${TWO}/more/of/it`, long.length + TWO.length - 4);
  assert.match(stood, /https:\/\/two\.e\S*… \(\d+ more characters\)$/);
  assert.deepEqual(linksIn({ path, rows: [[stood]] }), [ONE]);
  // So is one that the writer of the file has shortened, wherever the dots stand.
  const shortened = `${TWO}/a…/z ${TWO}/ab… (${TWO}/abc...), https://…/abc and ${ONE}, ${TWO}/a⋯, ${TWO}/ab [...], ${TWO}/abc […].`;
  assert.deepEqual(linksIn({ path }, shortened), [ONE]);
  assert.deepEqual(linksIn({ path }, `${TWO} ... and ${ONE} (1)`), [TWO, ONE]);
  assert.deepEqual(linksIn({ path }, `${TWO}/compare/one...two`), [`${TWO}/compare/one...two`]);
});
