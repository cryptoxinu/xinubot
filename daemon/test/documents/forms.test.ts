import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { type Placed, makePdf } from '../fixtures/workbooks/docs.ts';
import { readFile } from './support/books.ts';

const field = (name: string, bottom: number, more: string): string =>
  `/Subtype /Widget /T (${name}) /Rect [200 ${bottom} 300 ${bottom + 12}] /F 4 ${more}`;
const BOX = '/FT /Btn /AP << /N << /Yes 3 0 R /Off 3 0 R >> >>';
const labels = (...texts: string[]): Placed[] => texts.map((t, i) => [50, 783 - i * 20, t] as const);

test('doc.read: what is filled in a form of a PDF stands at its place, marked, and is found', async () => {
  const bytes = makePdf(
    [labels('Amount claimed:', 'Note:', 'I agree', 'It is sold', 'Land'), [[50, 800, 'The end']]],
    {
      over: [
        field('amount', 780, '/FT /Tx /V (1250.00)'),
        field('note', 760, '/FT /Tx'),
        field('agree', 740, `${BOX} /V /Yes /AS /Yes`),
        field('sold', 720, `${BOX} /V /Off /AS /Off`),
        field('land', 700, '/FT /Ch /Ff 131072 /Opt [(France) (Italy)] /V (Italy)'),
        '/Subtype /FreeText /Contents (paid in cash) /Rect [200 660 300 672] /DA (/F1 10 Tf 0 g) /F 4',
      ],
    },
  );
  const all = await readFile(bytes, { part: 'text' });
  assert.deepEqual(all.text?.split('\n'), [
    '[page 1] Amount claimed:\t[filled in: 1250.00]',
    'Note:\t[empty]',
    'I agree\t[box "agree": yes]',
    'It is sold\t[box "sold": no]',
    'Land\t[filled in: Italy]',
    '[typed in: paid in cash]',
    '[page 2] The end',
  ]);
  assert.match(all.notes?.join() ?? '', /fields of a form: 5 with a value.* and 1 empty/);
  assert.equal(all.exact, true);
  assert.deepEqual((await readFile(bytes, { query: '1250' })).locators, ['page 1']);

  const signed = await readFile(
    makePdf([labels('Signed')], {
      over: [field('sign', 780, '/FT /Sig /V << /Type /Sig /Filter /Adobe.PPKLite >>')],
    }),
    { part: 'text' },
  );
  assert.equal(signed.exact, false);
  assert.match(signed.notes?.join() ?? '', /1 field of the form.*could not be read/);
});

test('doc.read: a box says which one it is, and a field stands in its own column of a line', async () => {
  const box = (name: string, left: number, isOn: boolean): string => {
    const state = isOn ? '/V /Yes /AS /Yes' : '/V /Off /AS /Off';
    return `/Subtype /Widget /T (${name}) /Rect [${left} 780 ${left + 10} 790] /F 4 ${BOX} ${state}`;
  };
  const cell = (name: string, left: number, bottom: number, value: string): string =>
    `/Subtype /Widget /T (${name}) /Rect [${left} ${bottom} ${left + 60} ${bottom + 12}] /F 4 /FT /Tx${value === '' ? '' : ` /V (${value})`}`;
  // The boxes stand to the left of their words, so what comes behind a word is the box of the next one.
  const line: Placed[] = [
    [50, 783, 'Married?'],
    [130, 783, 'Yes'],
    [190, 783, 'No'],
    [50, 743, 'Item'],
    [150, 743, '2023'],
    [250, 743, '2024'],
    [50, 723, 'Food'],
    [50, 703, 'Rent'],
  ];
  const r = await readFile(
    makePdf([line], {
      over: [
        ...[box('single', 175, true), box('married', 115, false)],
        ...[cell('f23', 150, 720, ''), cell('f24', 250, 720, '44')],
        ...[cell('r23', 150, 700, '900'), cell('r24', 250, 700, '')],
      ],
    }),
    { part: 'text' },
  );
  assert.deepEqual(
    r.text?.split('\n').map((l) => l.replaceAll(/\s+/g, ' ')),
    [
      '[page 1] Married? [box "married": no] Yes [box "single": yes] No',
      'Item 2023 2024',
      'Food [empty] [filled in: 44]',
      'Rent [filled in: 900] [empty]',
    ],
  );
});

test('doc.read: a page that is only a form is no picture', async () => {
  const empty = await readFile(makePdf([[]], { over: [field('Amount due', 780, '/FT /Tx')] }), {
    part: 'text',
  });
  assert.deepEqual(
    [empty.text, empty.scanned],
    ['[page 1] [a form with 1 empty field: Amount due]', undefined],
  );
  const filled = await readFile(makePdf([[]], { over: [field('Amount due', 780, '/FT /Tx /V (7)')] }));
  assert.equal(filled.scanned, undefined);
});

test('doc.read: a page that is damaged or whose letters have no names is told as such and not as a picture', async () => {
  const fine: Placed[] = [[50, 800, 'fine']];
  const lines = Array.from(
    { length: 300 },
    (_, i) => `BT /F1 10 Tf 50 ${800 - i} Td (line ${i * 7919}) Tj ET`,
  );
  const half = deflateSync(Buffer.from(lines.join('\n')));
  half.fill(0x55, half.length >> 1);
  for (const [name, packed] of [
    ['from the middle on', half],
    ['from its start', Buffer.from('nonsense')],
  ] as const) {
    const r = await readFile(makePdf([[], fine], { packed }), { part: 'text' });
    assert.deepEqual([r.exact, r.scanned], [false, undefined], name);
    assert.match(r.notes?.join() ?? '', /1 page is damaged.*: 1\./, name);
    assert.match(r.text ?? '', /\[page 2\] fine/, name);
  }
  const lost = makePdf([fine, fine]).toString('latin1').replace('/Kids [5 0 R', '/Kids [9 0 R');
  assert.match(
    (await readFile(Buffer.from(lost, 'latin1'), { part: 'text' })).notes?.join() ?? '',
    /list of pages is damaged/,
  );

  const font =
    '<< /Type /Font /Subtype /Type0 /BaseFont /Invented /Encoding /Identity-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Invented /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor << /Type /FontDescriptor /FontName /Invented /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >> >>] >>';
  const signs = await readFile(makePdf([[[50, 800, '\x00\x01\x00\x02\x00\x03']]], { font }), {
    part: 'text',
  });
  assert.deepEqual([signs.text, signs.exact, signs.scanned], ['', false, undefined]);
  assert.match(signs.notes?.join() ?? '', /font of 1 page does not say which letters/);
});
