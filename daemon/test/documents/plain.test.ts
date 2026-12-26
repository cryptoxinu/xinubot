import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shapeOf } from '../../src/documents/csv/read.ts';
import { open } from '../../src/documents/parse.ts';
import { TODAY, ask, csv, describe, openBook, readFile, refuses, tablesIn } from './support/books.ts';

test('open: a web page is read as a document, whatever its name says, and is never a table', async () => {
  const page = Buffer.from(
    '<!DOCTYPE html>\n<html><head><title>Rates</title><style>p{a:b}</style><script>let a = "1,2,3";</script></head>\n<body><h1>Rates &amp; more</h1><p>From <b>May</b></p><img src="x">\n<table><tr><th>Item</th><th>2024</th><th>2025</th></tr><tr><td colspan=2>Rent</td><td>500</td></tr><tr><td rowspan="2">Heat</td><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table></body></html>',
  );
  const r = await readFile(page, { part: 'text' }, 'rates.xlsx');
  assert.equal(r.kind, 'html');
  assert.deepEqual(r.text?.split('\n'), [
    '[p1] Rates',
    '[p2] # Rates & more',
    '[p3] From May',
    '[t1r1] | Item | 2024 | 2025 |',
    '[t1r2] | Rent | ← | 500 |',
    '[t1r3] | Heat | 1 | 2 |',
    '[t1r4] | ↑ | 3 | 4 |',
  ]);
  assert.equal(r.exact, false);
  assert.match(r.notes?.join('\n') ?? '', /1 picture of the page was not read/);
  assert.match(r.notes?.join('\n') ?? '', /1 script of the page did not run/);
  const bare = await readFile(
    Buffer.from('<html><body><div id=app></div><script src=a></script></body></html>'),
  );
  assert.match(bare.notes?.join() ?? '', /holds no text of its own; 1 script may make it/);
});

test('open: a letter is a text and no table; a table keeps its reader without a good name', async () => {
  const letter = Buffer.from(
    'Dear Ada,\n\nthank you, as always, for the parcel, the books and the lamp.\nWe came home on Monday, late.\n\nYours,\nBen\n',
  );
  const r = await readFile(letter, { part: 'text' }, 'letter.txt');
  assert.deepEqual([r.kind, r.exact, r.locators], ['text', true, ['line 1 to line 7']]);
  assert.deepEqual((await readFile(letter, { query: 'LAMP' }, 'letter.txt')).locators, ['line 3']);
  assert.equal((await readFile(letter, {}, 'attachment')).kind, 'text');
  assert.equal((await readFile(Buffer.from('{"a": [1, 2],\n"b": [3, 4]}'), {}, 'a.json')).kind, 'text');
  assert.equal((await openBook(csv('Item,Sum\na,1\nb,2\n'), 'export')).kind, 'csv');
  assert.equal((await openBook(csv('Item\na\nb\n'), 'one.csv')).kind, 'csv');
  await refuses(
    open(Buffer.from('<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook/>'), 'a.xls', {
      today: TODAY,
    }),
    /old XML kind.*saved as/,
    'unsupported',
  );
});

test('open.csv: a short table below more lines about it is a table, and a letter under such a name is none', async () => {
  const about = Array.from({ length: 5 }, (_, i) => `About ${i};x\n`).join('');
  const opened = await open(csv(`${about}Day;Item;Sum\n2024-01-05;a;1\n2024-01-06;b;2\n`), 'a.csv', {
    today: TODAY,
  });
  assert.ok('book' in opened);
  const letter =
    'Dear Ann,\nplease send me the list, the plan, and the key.\nThanks,\nBen\n\nA line\nB line\nC\n';
  assert.ok('doc' in (await open(csv(letter), 'a.csv', { today: TODAY })));
});

test('open.csv: a mark in the names or numbers does not part the fields; a guess is told and can be put right', async () => {
  const bytes = csv('Betrag, EUR;Menge\n1,5;2\n2,5;3\n');
  const [t] = await tablesIn(bytes);
  assert.deepEqual(
    t?.columns.map((c) => c.name),
    ['Betrag, EUR', 'Menge'],
  );
  const map = await describe(bytes);
  assert.equal(map.exact, false);
  assert.match(map.warnings.join(), /";" and "," part the first 3 lines equally well.*say separator/);
  const sum = { table: t?.id ?? '', measures: [{ fn: 'sum' as const, column: 'Betrag, EUR', as: 's' }] };
  const got = await ask(bytes, sum);
  assert.deepEqual([got.rows, got.exact], [[[{ n: '4' }]], false]);
  const stated = await open(bytes, 'a.csv', { today: TODAY, separator: ',' });
  assert.ok('book' in stated);
  assert.deepEqual(stated.book.doubts, [], 'what is stated is no guess');
  assert.equal((await describe(csv('Item,Sum\na,1\nb,2\n'))).exact, true);
  // Commas in amounts part nothing, though as many lines have one, or more.
  for (const about of ['Paid;1,5', 'Paid;1,5\nOpen;2,5'])
    for (const name of ['Sum', 'Sum, net']) {
      const { mark, other } = shapeOf(csv(`${about}\nItem;${name};Paid\na;1,5;1\nb;2,5;3\nc;;3,25\n`));
      assert.deepEqual([mark, other], [';', null]);
    }
  // Written on another computer: which letters are meant is a guess.
  const old = Buffer.from('Name;Sum\nM\u00fcller;1\n', 'latin1');
  assert.match((await describe(old)).warnings.join(), /no UTF-8.*1 special letter/);
});
