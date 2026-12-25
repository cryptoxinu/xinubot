import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { TextChange } from '../../src/documents/edits.ts';
import { DocFault } from '../../src/documents/limits.ts';
import type { OwnersWord } from '../../src/documents/signed.ts';
import type { Change } from '../../src/documents/work.ts';
import { type SheetMade, oneSheet } from '../fixtures/workbooks/book.ts';
import { makeDeck, makeWord, para, run, table } from '../fixtures/workbooks/docs.ts';
import { readFile } from './support/books.ts';
import {
  certificate,
  changed,
  partsOf,
  signedBy,
  textOf,
  withParts,
  withoutPart,
} from './support/signed-office.ts';

const AGAIN = /^The copy has to be signed again/;
const refused = (work: Promise<unknown>, words: RegExp, code = 'conflict'): Promise<void> =>
  assert.rejects(work, (e) => {
    assert.ok(e instanceof DocFault, String(e));
    assert.match(e.message, words);
    assert.equal(e.code, code, e.message);
    return true;
  });
const all = (answer: JsonObject, name: string): string[] => (answer[name] ?? []) as string[];

const RENT = 'The rent is 900 euro.';
const LOWER: TextChange = { edits: [{ find: '900', replace: '950' }] };
const text = (change: TextChange = LOWER, word: OwnersWord | null = 'take_out'): Change => ({
  ...{ op: 'text', change, isUntracked: false, ...(word === null ? {} : { onSigned: word }) },
});
const wordOf = async (bytes: Buffer): Promise<string> => (await readFile(bytes, { part: 'text' })).text ?? '';
const letter = (...body: string[]): Buffer =>
  makeWord({
    body: [para('Lease'), para(RENT), ...body.map((b) => (b.startsWith('<') ? b : para(b)))].join(''),
  });
/** The line for a signature, as Word puts it there. What it shows once it is signed stands in the signature. */
const LINE =
  '<w:p><w:r><w:pict xmlns:v="v" xmlns:o="o"><v:shape alt="Microsoft Office Signature Line..."><o:signatureline v:ext="edit" id="{1}" o:suggestedsigner="Ana Example" issignatureline="t"/></v:shape></w:pict></w:r></w:p>';
const GONE = /_xmlsignatures|digital-signature|SignatureText/;

test('unsign.word.digital: with an order the copy has no part of the signature, and its line stands empty', async (t) => {
  const old = signedBy(letter(LINE, 'Last words'), certificate(t), { line: 'Ana Example' });
  assert.match(textOf(partsOf(old)), GONE);
  await refused(
    changed(old, text(LOWER, null)),
    /This file is signed: the file \(digital\): Ana Example, 2026-03-04\. .* signed: "take_out"/s,
  );
  const { made, answer } = await changed(old, text());
  const parts = partsOf(made);
  assert.doesNotMatch(textOf(parts), GONE);
  assert.match(parts.get('word/document.xml') ?? '', /o:signatureline/);
  assert.match(await wordOf(made), /The rent is 950 euro/);
  assert.deepEqual(all(answer, 'notes'), [
    'The copy has to be signed again by Ana Example; the old signature and its day are not in it.',
  ]);
  assert.deepEqual(all(answer, 'takenOut'), ['the file (digital): Ana Example, 2026-03-04']);
  // Everything else is as it was.
  for (const [name, x] of partsOf(old))
    if (parts.has(name) && !['word/document.xml', '_rels/.rels', '[Content_Types].xml'].includes(name))
      assert.equal(parts.get(name), x, name);
});

test('unsign.deck.digital: a signed deck is changed in the same way', async (t) => {
  const old = signedBy(makeDeck([{ title: 'Offer', lines: [RENT] }]), certificate(t));
  await refused(changed(old, text(LOWER, null)), /This file is signed/);
  const { made } = await changed(old, text());
  assert.doesNotMatch(textOf(partsOf(made)), GONE);
});

/** The places at which people type their name and the day, with what stands there and what is left. */
const TYPED: [what: string, body: string[], gone: RegExp, stays: RegExp][] = [
  [
    'behind a colon',
    ['Signature: Ana Example', 'Date: 4 March 2026'],
    /Ana Example|4 March/,
    /Signature:[^]*Date:/,
  ],
  [
    'on a line',
    ['Tenant signature: ____Ana Example____  Date: 04/03/2026'],
    /Ana|04\/03/,
    /Tenant signature: _+[^]*Date:/,
  ],
  ['in one breath', ['Signature: Ana Example Date: 4 March 2026'], /Ana|4 March/, /Signature:.*Date:/],
  [
    'behind a tab',
    [`<w:p>${run('Unterschrift:')}<w:r><w:tab/></w:r>${run('Ana Example')}</w:p>`],
    /Ana/,
    /Unterschrift/,
  ],
  ['with /s/', ['/s/ Ana Example', 'Dated 2026-03-04'], /Ana/, /Last words/],
  [
    'in pieces',
    [`<w:p>${run('Signature: A')}${run('na Exa', '<w:i/>')}${run('mple')}</w:p>`],
    /Ana|mple/,
    /Signature:/,
  ],
  ['above its caption', ['Ana Example', '(Signature)'], /Ana/, /\(Signature\)/],
  [
    'in a row',
    [
      table([
        ['Signature', 'Ana Example'],
        ['Date', '4 March 2026'],
      ]),
    ],
    /Ana|4 March/,
    /Signature[^]*Date/,
  ],
  [
    'in a column',
    [
      table([
        ['Signature', 'Date'],
        ['Ana Example', '4 March 2026'],
      ]),
    ],
    /Ana|4 March/,
    /Signature \| Date/,
  ],
  ['initials', ['Initials: AE'], /AE/, /Initials:/],
];
test('unsign.word.typed: a name typed at a place for a signature goes, with its day, and the caption stays', async (t) => {
  for (const [what, body, gone, stays] of TYPED)
    await t.test(what, async () => {
      const old = letter(...body, 'Last words');
      assert.match(await wordOf(old), gone);
      await refused(changed(old, text(LOWER, null)), /This file is signed/);
      const { made, answer } = await changed(old, text());
      const now = await wordOf(made);
      assert.doesNotMatch(now, gone);
      assert.match(now, stays);
      assert.match(now, /950 euro[^]*Last words/);
      assert.match(all(answer, 'notes')[0] ?? '', AGAIN);
      assert.match(all(answer, 'takenOut').join(), gone);
    });
});

const picture = (id: string, name: string): string =>
  `<w:r><w:drawing><wp:inline xmlns:wp="wp"><wp:docPr id="1" name="${name}"/><a:graphic xmlns:a="a"><pic:pic xmlns:pic="p"><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphic></wp:inline></w:drawing></w:r>`;
const media = (id: string, content: string): { id: string; type: string; part: string; content: string } => ({
  ...{ id, type: 'image', part: `word/media/${id}.png`, content },
});
test('unsign.word.drawn: a picture of a signature goes out of the file, and a logo stays', async (t) => {
  const cases: [what: string, body: string[]][] = [
    ['at its caption', [`<w:p>${run('Signature: ')}${picture('ink', 'Picture 2')}</w:p>`]],
    ['above its caption', [`<w:p>${picture('ink', 'Picture 2')}</w:p>`, 'Signature of tenant']],
    ['by its name', [`<w:p>${picture('ink', 'my signature.png')}</w:p>`]],
    ['by hand', [`<w:p>${picture('ink', 'Ink 3')}</w:p>`]],
    ['in a table', [table([['Signature', `<w:p>${picture('ink', 'Picture 2')}</w:p>`]])]],
  ];
  for (const [what, body] of cases)
    await t.test(what, async () => {
      const old = withParts(
        letter(`<w:p>${picture('logo', 'Picture 1')}</w:p>`, 'Between', 'More', 'Text', ...body),
        'word/document.xml',
        [media('ink', 'INKED'), media('logo', 'LOGO')],
      );
      await refused(changed(old, text(LOWER, null)), /drawn/);
      const { made, answer } = await changed(old, text());
      const parts = partsOf(made);
      assert.doesNotMatch(textOf(parts), /INKED|"ink"|ink\.png/);
      assert.equal(parts.get('word/media/logo.png'), 'LOGO');
      assert.match(all(answer, 'notes')[0] ?? '', AGAIN);
    });
});

test('unsign.word.unsure: what may be a signature goes too, and the answer says what stood there', async () => {
  const { answer } = await changed(letter('Initials: AE'), text());
  assert.match(all(answer, 'notes').join('\n'), /Emptied as well, as it may belong to a signature: .*AE/);
});

test('unsign.word.blank: what the owner calls blank is changed as it is, unless a program has signed it', async (t) => {
  const old = letter('Signature: Robin Example');
  const { made, answer } = await changed(old, text(LOWER, 'blank'));
  assert.match(await wordOf(made), /950 euro[^]*Signature: Robin Example/);
  assert.deepEqual(answer['takenOut'], []);
  assert.match(
    all(answer, 'notes').join(),
    /Left as it is, since the owner says that nobody has signed: .*Robin Example/,
  );
  const digital = signedBy(old, certificate(t));
  await refused(changed(digital, text(LOWER, 'blank')), /not blank: the file \(digital\): Ana Example/);
});

test('unsign.word.none: a letter that speaks of signatures and names is signed by nobody', async (t) => {
  const bodies: string[][] = [
    ['Signature: ________', 'Date: ________'],
    ['Signature of tenant:', 'Name: Ana Example', 'Date: 4 March 2026'],
    ['Please sign here', 'Ana Example'],
    ['The signature of the tenant is missing: Ana Example has been told.'],
    [
      table([
        ['Name', 'Signature', 'Date'],
        ['Ana Example', '', '4 March 2026'],
        ['Ben Example', '', ''],
      ]),
    ],
    ['Kind regards', 'Ana Example'],
    ['Signature', 'Title: Director'],
    ['Signed copies: Three Parties Only'],
  ];
  for (const body of bodies)
    await t.test(
      body
        .join(' / ')
        .replaceAll(/<[^>]*>+/g, ' ')
        .slice(0, 60),
      async () => {
        const { answer } = await changed(letter(...body), text(LOWER, null));
        assert.deepEqual(answer['takenOut'], []);
      },
    );
});

test('unsign.word.owner: no change writes over a signature or puts one back', async () => {
  const old = letter('Signature: Ana Example');
  const with_ = (find: string, replace: string): Change => text({ edits: [{ find, replace }] });
  await refused(changed(old, with_('Ana Example', 'Ben Example')), /only the owner does/, 'needs_app');
  await refused(changed(old, with_(RENT, '/s/ Ana Example')), /only the owner does/, 'needs_app');
});

type Rows = SheetMade['rows'];
const PRICES: Rows = [['Item', 'Price'], ['Tea', 4], ['Total', { v: 4, f: 'SUM(B2:B2)' }], []];
const cells = (word: OwnersWord | null = 'take_out', ref = 'B2'): Change => ({
  ...{ op: 'cells', formulasAsText: false, ...(word === null ? {} : { onSigned: word }) },
  changes: [{ op: 'set', sheet: 'Data', cells: [{ ref, value: { n: '5' } }] }],
});
const inCells = (bytes: Buffer): string => textOf(partsOf(bytes));

test('unsign.sheet.digital: with an order the copy of a signed workbook has no part of the signature', async (t) => {
  const old = signedBy(oneSheet(PRICES), certificate(t));
  await refused(
    changed(old, cells(null)),
    /This file is signed: the file \(digital\): Ana Example, 2026-03-04/,
  );
  const { made, answer } = await changed(old, cells());
  assert.doesNotMatch(inCells(made), GONE);
  assert.match(inCells(made), /<v>5<\/v>/);
  assert.deepEqual(all(answer, 'notes'), [
    'The copy has to be signed again by Ana Example; the old signature and its day are not in it.',
  ]);
});

test('unsign.sheet.typed: a name in a cell for a signature goes, with its day', async (t) => {
  const day = { v: 46085, z: 'yyyy-mm-dd' };
  const cases: [what: string, rows: Rows, style?: 'bare' | 'prefixed'][] = [
    [
      'to the right',
      [
        ['Signature', 'Ana Example'],
        ['Date', day],
      ],
    ],
    ['in one line', [['Signature:', 'Ana Example', 'Date:', day]]],
    ['in one cell', [['Signature: Ana Example   Date: 4 March 2026']]],
    ['some cells away', [['Signature of buyer', null, 'Ana Example', null, 'Date', '4 March 2026']]],
    ['with /s/', [['/s/ Ana Example']]],
    ['above', [['Ana Example'], ['(Signature)']]],
    [
      'with a prefix',
      [
        ['Signature', 'Ana Example'],
        ['Date', day],
      ],
      'prefixed',
    ],
  ];
  for (const [what, rows, style] of cases)
    await t.test(what, async () => {
      const old = oneSheet([...PRICES, ...rows], style === undefined ? {} : { book: { style } });
      assert.match(inCells(old), /Ana Example/);
      await refused(changed(old, cells(null)), /This file is signed/);
      const { made, answer } = await changed(old, cells());
      assert.doesNotMatch(inCells(made), /Ana Example|<v>46085|4 March/);
      assert.match(all(answer, 'notes')[0] ?? '', AGAIN);
      if (rows.flat().includes(day)) assert.match(all(answer, 'takenOut').join(), /2026-03-04/);
    });
});

test('unsign.sheet.drawn: a picture over the place for a signature goes out of the file, and a logo stays', async () => {
  const anchor = (id: string, row: number): string =>
    `<xdr:twoCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row + 1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Picture 1"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="${id}"/></xdr:blipFill></xdr:pic></xdr:twoCellAnchor>`;
  const base = oneSheet([...PRICES, [], [], [], [], ['Signature'], []], { after: '<drawing r:id="d1"/>' });
  const drawing = `<xdr:wsDr xmlns:xdr="x" xmlns:a="a" xmlns:r="r">${anchor('logo', 0)}${anchor('ink', 8)}</xdr:wsDr>`;
  const old = withParts(
    withParts(base, 'xl/worksheets/sheet1.xml', [
      { id: 'd1', type: 'drawing', part: 'xl/drawings/drawing1.xml', content: drawing },
    ]),
    'xl/drawings/drawing1.xml',
    ['ink', 'logo'].map((id) => ({
      id,
      type: 'image',
      part: `xl/media/${id}.png`,
      content: id.toUpperCase(),
    })),
  );
  await refused(changed(old, cells(null)), /drawn/);
  const { made } = await changed(old, cells());
  assert.doesNotMatch(inCells(made), /INK|"ink"|ink\.png/);
  assert.match(inCells(made), /LOGO/);
});

test('unsign.sheet.none: tables with such names hold data, and a blank form is signed by nobody', async (t) => {
  const sheets: Rows[] = [
    [
      ['Signature', ''],
      ['Date', ''],
    ],
    [
      ['Name', 'Signed by', 'Cost Center'],
      ['Lamp', 'Ana Example', 'North'],
      ['Chair', 'Ben Example', 'South'],
    ],
    [
      ['Contract', 'Signature', 'Cost Center'],
      ['A-1', 'yes', 'North Wing'],
      ['A-2', 'no', 'South Wing'],
    ],
    [
      ['Prepared by', 'Ana Example'],
      ['Date', 46085],
    ],
  ];
  for (const rows of sheets)
    await t.test(JSON.stringify(rows[0]), async () => {
      const { answer } = await changed(oneSheet([...PRICES, ...rows]), cells(null));
      assert.deepEqual(answer['takenOut'], []);
    });
});

test('unsign.sheet.owner: no change sets the cell of a signature', async () => {
  const old = oneSheet([...PRICES, ['Signature', 'Ana Example']]);
  await refused(changed(old, cells('take_out', 'B5')), /only the owner does/, 'needs_app');
});

test('unsign.check: a copy with a signature left in it, or without something else, is not handed over', async (t: TestContext) => {
  const cert = certificate(t);
  const old = signedBy(letter('Signature: Ana Example'), cert);
  const failed = (spoil: (made: Buffer) => Buffer, words: RegExp): Promise<void> =>
    assert.rejects(changed(old, text(), spoil), words);
  await failed((made) => signedBy(made, cert), /stands in it still|list of parts/);
  await failed(() => old, /list of parts|stands in it still/);
  await failed((made) => withoutPart(made, 'word/styles.xml'), /list of parts/);
});
