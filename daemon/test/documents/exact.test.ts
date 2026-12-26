import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Ask, parse } from '../../src/documents/parse.ts';
import { DocFault } from '../../src/documents/limits.ts';
import { type Content, oneSheet } from '../fixtures/workbooks/book.ts';
import { makePdf, makeWord, para, run } from '../fixtures/workbooks/docs.ts';
import { TODAY, ask, csv, tagOf } from './support/books.ts';

/** What one operation says of one file: refused, exact, or not exact with its lines. */
async function said(
  bytes: Buffer,
  ask: Ask,
): Promise<{ refused?: string; exact?: boolean; lines: string[] }> {
  try {
    const { answer } = await parse(
      { files: { input: { name: 'file', tag: tagOf(bytes) } }, today: TODAY, withEntries: false, ask },
      () => bytes,
    );
    assert.equal(typeof answer['exact'], 'boolean', `${ask.op} says whether it is exact`);
    return {
      exact: answer['exact'] === true,
      lines: (answer['notes'] ?? answer['warnings'] ?? []) as string[],
    };
  } catch (e) {
    if (e instanceof DocFault) return { refused: e.message, lines: [] };
    throw e;
  }
}
/** Every way to ask about a table of two columns, K and V. */
const ofTables = (t: string, sought: string | number = 7): Record<string, Ask> => ({
  describe: { op: 'describe' },
  sample: { op: 'sample', table: t, count: 20 },
  'query of rows': { op: 'query', query: { table: t } },
  'query of a sum': {
    op: 'query',
    query: { table: t, measures: [{ fn: 'sum', column: 'V', as: 's' }] },
  },
  'query with a condition': {
    op: 'query',
    query: { table: t, where: [{ field: 'V', op: 'gt', value: 0 }] },
  },
  'query in order': { op: 'query', query: { table: t, sort: [{ field: 'V', dir: 'asc' }] } },
  find: { op: 'find', value: sought, table: t },
});
const ofTexts: Record<string, Ask> = {
  outline: { op: 'read' },
  text: { op: 'read', part: 'text' },
  search: { op: 'read', query: 'one' },
};

const K_V: Content[] = ['K', 'V'];
/** Files with one thing each that is not wholly understood, or that code had to guess. */
const TROUBLED: Record<
  string,
  [
    bytes: Buffer,
    range: string,
    more?: {
      sought?: string | number;
      /** What the trouble does not touch: a cell that is shown or compared as it stands. */
      sound?: string[];
    },
  ]
> = {
  'a word among numbers': [
    oneSheet([K_V, ['a', 1], ['b', 'n/a'], ['c', 5], ['d', 7]]),
    'Data!A1:B5',
    { sound: ['sample', 'query of rows', 'find'] },
  ],
  'an error': [oneSheet([K_V, ['a', 1], ['b', { f: '1/0', v: '#DIV/0!', t: 'e' }], ['c', 5]]), 'Data!A1:B4'],
  'a formula without a value': [oneSheet([K_V, ['a', 1], ['b', { f: 'X1' }], ['c', 5]]), 'Data!A1:B4'],
  'a stored sum that is wrong': [
    oneSheet([
      ['K', 'V', 'W'],
      ['a', { f: 'SUM(C2:C2)', v: 9 }, 1],
      ['b', { f: 'SUM(C3:C3)', v: 5 }, 5],
    ]),
    'Data!A1:C3',
  ],
  'values from before the last change': [
    oneSheet([K_V, ['a', { f: 'X1', v: 1 }], ['b', 5]], { book: { calc: '<calcPr calcMode="manual"/>' } }),
    'Data!A1:B3',
  ],
  'a total that nobody can prove': [
    oneSheet([K_V, ['a', 10], ['Total', 11], ['c', 5]]),
    'Data!A1:B4',
    { sound: ['find'] },
  ],
  'rows below a blank row': [
    oneSheet([K_V, ['a', 1], ['b', 5], [], ['c', 7]]),
    'Data!A1:B3',
    { sound: ['find'] },
  ],
  'a decimal sign that can be either': [csv('K;V\na;1.234\nb;5.678\n'), 'Sheet1!A1:B3', { sought: 1234 }],
  'days that can be read two ways': [
    csv('K,V\na,05/04/2026\nb,06/04/2026\n'),
    'Sheet1!A1:B3',
    { sought: '2026-04-05' },
  ],
  'a mark that is guessed': [csv('K, L;V\nx, y;1\nz, z;2\n'), 'Sheet1!A1:B3'],
  'letters of another alphabet': [Buffer.from('K,V\n\u00cf\u00f0\u00e8,1\nx,2\n', 'latin1'), 'Sheet1!A1:B3'],
  'a letter that the table does not have': [
    Buffer.from('K,V\nM\u0081ller,1\nx,2\n', 'latin1'),
    'Sheet1!A1:B3',
  ],
  'a line with a field too many': [csv('K,V\na,1\nb,2,3\nc,4\n'), 'Sheet1!A1:B4'],
};
const PICTURE = '<w:p><w:r><w:drawing><a:blip xmlns:a="a" r:embed="r1"/></w:drawing></w:r></w:p>';
const TROUBLED_TEXTS: Record<string, Buffer> = {
  'a picture in a text': makeWord({ body: para('one') + PICTURE }),
  'numbers of a list': makeWord({
    body: `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run('one')}</w:p>`,
  }),
  'a page without text': makePdf([[[50, 800, 'one']], []]),
  'a page that is damaged': makePdf([[], [[50, 800, 'one']]], { packed: Buffer.from('nonsense') }),
  'a field that cannot be read': makePdf([[[50, 800, 'one']]], {
    over: [
      '/Subtype /Widget /T (s) /Rect [200 700 300 712] /F 4 /FT /Sig /V << /Type /Sig /Filter /Adobe.PPKLite >>',
    ],
  }),
  'a page of the web with a picture': Buffer.from('<html><body><p>one<img src=a></p></body></html>'),
  'letters of another alphabet': Buffer.from('one \u00cf\u00f0\u00e8\nand two', 'latin1'),
};

/**
 * The rule above all others of L45. It is held here for every operation and every kind of trouble at once, so that a new
 * operation or a new reader cannot leave it out.
 */
test('exact: it is said only when all that went into the answer was understood; else one line says what was not, with a count', async () => {
  const wrong: string[] = [];
  const check = async (
    name: string,
    bytes: Buffer,
    asks: Record<string, Ask>,
    sound: readonly string[] = [],
  ): Promise<void> => {
    for (const [op, ask] of Object.entries(asks)) {
      const r = await said(bytes, ask);
      if (r.refused !== undefined) continue;
      if (sound.includes(op)) {
        if (r.exact !== true) wrong.push(`${name}, ${op}: it is not called exact: ${r.lines.join()}`);
      } else if (r.exact === true) wrong.push(`${name}, ${op}: it is called exact`);
      else if (!r.lines.some((l) => /\d/.test(l)))
        wrong.push(`${name}, ${op}: no count in ${JSON.stringify(r.lines)}`);
    }
  };
  for (const [name, [bytes, id, { sought, sound } = {}]] of Object.entries(TROUBLED))
    await check(name, bytes, ofTables(id, sought), sound);
  for (const [name, bytes] of Object.entries(TROUBLED_TEXTS)) await check(name, bytes, ofTexts);
  assert.deepEqual(wrong, []);
});

test('exact: a file that is wholly understood gives exact answers, in every operation', async () => {
  const sound: [string, Buffer, Record<string, Ask>][] = [
    ['a workbook', oneSheet([K_V, ['a', 1], ['b', 5], ['c', 7]]), ofTables('Data!A1:B4')],
    ['a workbook with a total', oneSheet([K_V, ['a', 1], ['b', 5], ['Total', 6]]), ofTables('Data!A1:B4')],
    ['a CSV of an old program', Buffer.from('K;V\nM\u00fcller;1\nx;2\n', 'latin1'), ofTables('Sheet1!A1:B3')],
    ['a CSV', csv('K,V\na,1\nb,5\nc,7\n'), ofTables('Sheet1!A1:B4')],
    ['a text of Word', makeWord({ body: para('one') }), ofTexts],
    ['a PDF', makePdf([[[50, 800, 'one']]]), ofTexts],
    ['a page of the web', Buffer.from('<html><body><h1>one</h1></body></html>'), ofTexts],
    ['a text', Buffer.from('one\ntwo'), ofTexts],
  ];
  for (const [name, bytes, asks] of sound)
    for (const [op, ask] of Object.entries(asks)) {
      const r = await said(bytes, ask);
      assert.deepEqual([r.refused, r.exact], [undefined, true], `${name}, ${op}: ${r.lines.join()}`);
    }
});

test('exact: a page of a list with one row says that the number of all of them is in doubt', async () => {
  const page = async (...rows: Content[][]) =>
    ask(oneSheet([K_V, ...rows]), { table: 'Data!A1:B3', limit: 1 });
  const cut = await page(['a', 1], ['b', 5], [], ['c', 7]);
  assert.deepEqual([cut.rows.length, cut.total, cut.exact], [1, 3, false]);
  assert.match(cut.notes.join(), /there are 2 rows/);
  const whole = await ask(oneSheet([K_V, ['a', 1], ['b', 5], ['c', 7]]), { table: 'Data!A1:B4', limit: 1 });
  assert.deepEqual([whole.rows.length, whole.total, whole.exact], [1, 3, true], whole.notes.join());
});
