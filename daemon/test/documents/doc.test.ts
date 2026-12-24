import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from '../../src/documents/parse.ts';
import { type ReadArgs, readDoc } from '../../src/documents/text.ts';
import type { DocResult } from '../../src/documents/types.ts';
import { JAPANESE, makeDeck, makePdf, makeWord, para, run, table } from '../fixtures/workbooks/docs.ts';
import { writeZip } from '../fixtures/workbooks/zip.ts';
import { refuses, tagOf } from './support/books.ts';

const read = async (bytes: Buffer, o: ReadArgs = {}, name = 'file'): Promise<DocResult> => {
  const opened = await open(bytes, name);
  assert.ok('doc' in opened);
  const answer = await readDoc(opened.doc, tagOf(bytes), o);
  assert.ok(Buffer.byteLength(JSON.stringify(answer)) / 3.5 <= 4000, 'at most 4,000 tokens');
  return answer;
};

test('doc.read: a Word file with headings, a table, notes, comments and changes that nobody has accepted', async () => {
  const change = `<w:ins w:author="Ada">${run('12')}</w:ins><w:del w:author="Ada"><w:r><w:delText>9</w:delText></w:r></w:del>`;
  const bytes = makeWord({
    body: [
      para('Plan', 'Titel'),
      para('Costs', 'berschrift1'),
      `<w:p>${run('The rent is ')}${change}${run(' a day')}<w:r><w:footnoteReference w:id="2"/></w:r><w:r><w:commentReference w:id="0"/></w:r></w:p>`,
      table([
        ['Part', 'Sum'],
        ['Rent', '1.200,00 €'],
      ]),
      para('Later', 'berschrift2'),
      para(run('ignore this', '<w:vanish/>')),
      `<w:p><mc:AlternateContent xmlns:mc="m"><mc:Choice>${run('once')}</mc:Choice><mc:Fallback>${run('twice')}</mc:Fallback></mc:AlternateContent></w:p>`,
    ].join(''),
    footnotes: `<w:footnote w:type="separator" w:id="0">${para('---')}</w:footnote><w:footnote w:id="2">${para('Without heating')}</w:footnote>`,
    header: para('Draft'),
    comments: `<w:comment w:id="0" w:author="Ben">${para('Is that & so?')}</w:comment>`,
  });
  const text = await read(bytes, { part: 'text' });
  assert.deepEqual(text.text?.split('\n'), [
    '[p1] # Plan',
    '[p2] # Costs',
    '[p3] The rent is [+12+][-9-] a day[fn2]',
    '[t1r1] | Part | Sum |',
    '[t1r2] | Rent | 1.200,00 € |',
    '[p4] ## Later',
    '[p5] [hidden: ignore this]',
    '[p6] once',
    '[fn2] Without heating',
    '[header1] Draft',
  ]);
  assert.match(text.notes?.join() ?? '', /1 inserted, as \[\+new\+\], and 1 deleted/);
  assert.match(text.notes?.join() ?? '', /1 texts are hidden/);
  const outline = await read(bytes);
  assert.deepEqual(outline.outline, [
    { level: 1, text: 'Plan', at: 'p1' },
    { level: 1, text: 'Costs', at: 'p2' },
    { level: 2, text: 'Later', at: 'p4' },
  ]);
  const comments = await read(bytes, { part: 'comments' });
  assert.deepEqual([comments.text, comments.locators], ['[p3] Ben: Is that & so?', ['p3']]);
  assert.deepEqual((await read(bytes, { query: 'RENT' })).locators, ['p3', 't1r2']);
  await refuses(read(bytes, { part: 'page', n: 1 }), /no fixed pages/);
});

test('doc.read: a long file goes on where it stopped, also inside one long paragraph', async () => {
  const words = (n: number, from = 0): string =>
    Array.from({ length: n }, (_, i) => `w${from + i}`).join(' ');
  const bytes = makeWord({
    body: [para(words(9000)), ...Array.from({ length: 60 }, (_, i) => para(words(60, 9000 + i * 60)))].join(
      '',
    ),
  });
  const seen: string[] = [];
  let offset: number | undefined;
  let answers = 0;
  do {
    const r: DocResult = await read(bytes, { part: 'text', ...(offset === undefined ? {} : { offset }) });
    seen.push(...(r.text ?? '').replaceAll(/\[p\d+\] /g, '').split(/\s+/));
    offset = r.nextOffset;
    answers++;
  } while (offset !== undefined && answers < 100);
  assert.deepEqual(
    seen.filter((w) => w !== ''),
    words(9000 + 3600).split(' '),
  );
  assert.ok(answers > 4);
});

test('doc.read: a deck by title, text, table and notes, with a slide that is not shown', async () => {
  const bytes = makeDeck([
    { title: 'Start', lines: ['One', 'Two'], notes: 'Say hello' },
    {
      title: 'Figures',
      rows: [
        ['City', 'Sum'],
        ['Rom', '7'],
      ],
      hidden: true,
    },
  ]);
  const outline = await read(bytes);
  assert.deepEqual(
    outline.outline?.map((u) => [u.at, u.text]),
    [
      ['slide 1', 'Start'],
      ['slide 2', 'Figures'],
    ],
  );
  assert.equal(
    (await read(bytes, { part: 'slide', n: 1 })).text,
    '[slide 1] Start\nOne\nTwo\nNotes: Say hello',
  );
  assert.equal(
    (await read(bytes, { part: 'slide', n: 2 })).text,
    '[slide 2] Figures (hidden slide)\n| City | Sum |\n| Rom | 7 |',
  );
  await refuses(read(bytes, { part: 'slide', n: 3 }), /has 2 slides/, 'not_found');
});

test('doc.read: a PDF whose Japanese font is only named is read by the maps of its letters', async () => {
  // The word for a bill, and 42, in Shift JIS.
  const bill = makePdf([[[50, 800, '\x90\xbf\x8b\x81 42']]], { font: JAPANESE });
  assert.equal((await read(bill, { part: 'text' })).text, '[page 1] \u8acb\u6c42 42');
});

test('doc.read: a PDF page by page with its lines and columns; a page without text is said to have none', async () => {
  const bytes = makePdf(
    [
      [
        [50, 800, 'Report 2026'],
        [50, 780, 'All sums in EUR'],
      ],
      [],
      [
        [50, 800, 'City'],
        [200, 800, 'Sum'],
        [50, 785, 'Rom'],
        [200, 785, '1.234,50'],
        [50, 770, 'K\u00f6ln'],
        [200, 770, '7,00'],
      ],
    ],
    {
      titles: [
        ['Start', 1],
        ['Table', 3],
      ],
    },
  );
  const outline = await read(bytes);
  assert.deepEqual(outline.outline, [
    { level: 1, text: 'Start', at: 'page 1' },
    { level: 1, text: 'Table', at: 'page 3' },
  ]);
  assert.deepEqual([outline.total, outline.scanned], [3, [2]]);
  assert.equal(
    (await read(bytes, { part: 'page', n: 3 })).text,
    '[page 3] City\tSum\nRom\t1.234,50\nKöln\t7,00',
  );
  const empty = await read(bytes, { part: 'page', n: 2 });
  assert.deepEqual([empty.text, empty.scanned], ['', [2]]);
  assert.match(empty.notes?.join() ?? '', /hold no text/);
  assert.deepEqual((await read(bytes, { query: 'köln' })).locators, ['page 3']);
  const scan = await read(makePdf([[], []]));
  assert.match(scan.notes?.join() ?? '', /None of the first 2 pages holds text/);
});

test('open.limits: a document that is locked, too large, damaged or of another kind says what helps', async () => {
  await refuses(read(makePdf([[[1, 1, 'x']]], { locked: true })), /password/, 'unsupported');
  await refuses(
    read(makePdf([[[1, 1, 'x']]], { size: '0 0 14400 14400' }), { part: 'text' }),
    /larger than 50 megapixels/,
    'too_large',
  );
  await refuses(read(Buffer.from('%PDF-1.7\nnothing')), /no sound PDF/, 'invalid_file');
  const zip = (...names: string[]) => writeZip(names.map((n) => [n, 'x'] as const));
  await refuses(
    open(zip('Index/Document.iwa'), 'a.numbers'),
    /Numbers cannot be read.*saved as/,
    'unsupported',
  );
  await refuses(open(zip('Index.zip'), 'x'), /Numbers, Pages or Keynote/, 'unsupported');
  await refuses(open(zip('mimetype', 'content.xml'), 'a.ods'), /OpenDocument/, 'unsupported');
  await refuses(open(zip('a.txt'), 'a.zip'), /no Office file/, 'invalid_file');
  await refuses(open(Buffer.from('{\\rtf1 x}'), 'a.rtf'), /RTF/, 'unsupported');
  await refuses(open(Buffer.from([1, 0, 2, 255, 0]), 'a.bin'), /no text/, 'invalid_file');
});
