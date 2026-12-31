import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { TextChange } from '../../src/documents/edits.ts';
import { DocFault, LIMITS } from '../../src/documents/limits.ts';
import type { NewFile } from '../../src/documents/make/spec.ts';
import type { OwnersWord } from '../../src/documents/signed.ts';
import type { StatedSpan } from '../../src/documents/verify.ts';
import { type Change, carryOut } from '../../src/documents/work.ts';
import { MAX_READ_BYTES } from '../../src/tools/files/hash.ts';
import { type SheetMade, makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { makeDeck, makeWord, para, run, table } from '../fixtures/workbooks/docs.ts';
import { TODAY, openBook, readFile, tagOf } from './support/books.ts';
import {
  certificate,
  changed,
  partsOf,
  signedBy,
  textOf,
  withPart,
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

test('unsign.word.unsure: what may be a signature stays also by an order, and the answer says where to look', async () => {
  const { made, answer } = await changed(letter('Initials: AE'), text());
  assert.match(await wordOf(made), /Initials: AE/);
  assert.deepEqual(all(answer, 'notes'), [
    'Nobody can tell from here whether somebody has signed: p3, at "Initials": "AE". It stands in the copy as it was. Ask the owner to look there and say whether it is a signature.',
  ]);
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
  await refused(
    changed(old, with_('Ana Example', 'Ben Example')),
    /Take the signature out first/,
    'needs_app',
  );
  await refused(
    changed(old, with_(RENT, '/s/ Ana Example')),
    /when the owner tells you to sign/,
    'needs_app',
  );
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
  await refused(changed(old, cells('take_out', 'B5')), /Take the signature out first/, 'needs_app');
});

test('signs.word: no change makes a name stand as a signature in a form that nobody has signed', async (t) => {
  const with_ = (find: string, replace: string): Change => text({ edits: [{ find, replace }] }, null);
  const form = letter('Signature: ________', 'By: {{who}}', 'Remarks: none');
  const row = letter(table([['Signature', 'open']]));
  const cases: [what: string, old: Buffer, change: Change][] = [
    ['on the line', form, with_('________', 'Ana Example')],
    ['with /s/', form, with_('Remarks: none', '/s/ Ana Example')],
    ['a mark that is filled', form, text({ fill: { who: '/s/ Ana Example' } }, null)],
    ['in the cell for it', row, with_('open', 'Ana Example')],
    ['the caption for a name', letter('Contact: Ana Example'), with_('Contact', 'Signature')],
    ['on a slide', makeDeck([{ title: 'Offer', lines: ['Open'] }]), with_('Open', '/s/ Ana Example')],
    [
      'in a table on a slide',
      makeDeck([{ title: 'Offer', rows: [['Signature', 'open']] }]),
      with_('open', 'Ana Example'),
    ],
  ];
  for (const [what, old, change] of cases)
    await t.test(what, () =>
      refused(changed(old, change), /Ana Example would stand in the copy as a signature/, 'needs_app'),
    );
});
test('signs.sheet: no change makes a name stand as a signature in a sheet that nobody has signed', async (t) => {
  const old = oneSheet([
    ...PRICES,
    ['Signature: Pending'],
    ['Signature', 'Pending'],
    ['Contact', 'Ana Example'],
  ]);
  const set = (ref: string, value: string): Change => ({
    ...{ op: 'cells', formulasAsText: false },
    changes: [{ op: 'set', sheet: 'Data', cells: [{ ref, value }] }],
  });
  for (const [ref, value] of [
    ['A5', 'Signature: Ana Example'],
    ['B6', 'Ana Example'],
    ['A7', 'Signature'],
    ['A5', '/s/ Ana Example'],
  ] as const)
    await t.test(`${ref} ${value}`, () =>
      refused(
        changed(old, set(ref, value)),
        /Ana Example would stand in the copy as a signature/,
        'needs_app',
      ),
    );
});
test('signs.blank: what the owner calls blank stays, and no other name comes beside it', async () => {
  const old = letter('Lines above', 'Signature: Robin Example', 'Remarks: none');
  const with_ = (find: string, replace: string): Change => text({ edits: [{ find, replace }] }, 'blank');
  // A paragraph above it that is emptied gives it another number, and it is the same one still.
  const { made } = await changed(old, with_('Lines above', ''));
  assert.match(await wordOf(made), /Signature: Robin Example/);
  await refused(changed(old, with_('none', '/s/ Ana Example')), /would stand in the copy/, 'needs_app');
  await refused(changed(old, with_('Robin', 'Ana')), /Ana Example would stand in the copy/, 'needs_app');
});
test('signs.free: ordinary words, names in print and a contract with lines to sign on are changed as before', async (t) => {
  const contract = letter(
    'The parties sign on the signature lines below. Signed copies go to both.',
    'Remarks: none',
    'Signature of tenant: ____________',
    'Name: {{tenant}}',
    'Date: ____________',
    table([
      ['Contract', 'Signed by'],
      ['A-1', 'open'],
    ]),
    'Kind regards',
    '{{sender}}',
  );
  const edits: [find: string, replace: string][] = [
    ['900', '950'],
    ['none', 'call Ana Example'],
    ['open', 'Ana Example'],
    ['Signed copies go to both', 'One signed copy goes to Ana Example'],
    ['The parties', 'Ana Example and Ben Example'],
  ];
  for (const [find, replace] of edits)
    await t.test(`${find} becomes ${replace}`, async () => {
      const { made } = await changed(contract, text({ edits: [{ find, replace }] }, null));
      assert.ok((await wordOf(made)).includes(replace));
    });
  const { made } = await changed(
    contract,
    text({ fill: { tenant: 'Ana Example', sender: 'Ben Example' } }, null),
  );
  assert.match(await wordOf(made), /Name: Ana Example[^]*Kind regards[^]*Ben Example/);
  const sheet = oneSheet([
    ...PRICES,
    ['Contract', 'Signed by', 'Value'],
    ['A-1', 'open', 900],
    ['A-2', 'open', 9],
  ]);
  const { made: book } = await changed(sheet, {
    ...{ op: 'cells', formulasAsText: false },
    changes: [{ op: 'set', sheet: 'Data', cells: [{ ref: 'B6', value: 'Ana Example' }] }],
  });
  assert.match(inCells(book), /Ana Example/);
});
test('signs.check: the checker by itself refuses a name that has come to stand as a signature', async () => {
  const old = letter('Signature: ________');
  const change = text({ edits: [{ find: '________', replace: 'Ana Example' }] }, null);
  const made = letter('Signature: Ana Example');
  const at = (partsOf(old).get('word/document.xml') ?? '').indexOf('________');
  const manifest = [
    { part: 'word/document.xml', was: [at, at + 8], now: [at, at + 11], kind: 'text' },
  ] satisfies StatedSpan[];
  const given = (b: Buffer): { name: string; tag: string } => ({ name: 'a.docx', tag: tagOf(b) });
  await refused(
    carryOut(
      {
        ...{ today: TODAY, work: { is: 'check', change }, stated: { manifest } },
        files: { input: given(old), next: given(made) },
      },
      (name) => (name === 'next' ? made : old),
    ),
    /a name stands in it as a signature/,
    'tool_failed',
  );
});
test('signs.new: a new file is signed by nobody, and one with lines to sign on and printed names is made', async (t) => {
  const make = (file: NewFile): Promise<unknown> =>
    changed(Buffer.from('x'), { op: 'make', file, isUntrusted: false });
  const sheet = (rows: string[][]): NewFile => ({
    kind: 'xlsx',
    sheets: [{ name: 'A', columns: [{ name: 'Point' }, { name: 'Answer' }], rows }],
  });
  const deck = (...bullets: string[]): NewFile => ({ kind: 'pptx', slides: [{ title: 'Offer', bullets }] });
  const signed: NewFile[] = [
    ...(['docx', 'pdf'] as const).flatMap((kind): NewFile[] => [
      { kind, markdown: '# Lease\n\nSignature: Ana Example' },
      { kind, markdown: 'The end.\n\n/s/ Ana Example' },
      { kind, markdown: '| Signature | Ana Example |\n|---|---|\n| Place | Graz |' },
    ]),
    sheet([['Signature', 'Ana Example']]),
    deck('/s/ Ana Example'),
  ];
  for (const file of signed)
    await t.test(JSON.stringify(file).slice(0, 80), () =>
      refused(make(file), /Ana Example would stand in the new file as a signature/, 'needs_app'),
    );
  const free: NewFile[] = [
    ...(['docx', 'pdf'] as const).flatMap((kind): NewFile[] => [
      { kind, markdown: '# Lease\n\nSignature: ____________\n\nName: Ana Example\n\nDate: ____________' },
      { kind, markdown: 'Dear Ben,\n\nthe lease was signed by Ana Example.\n\nKind regards\n\nAna Example' },
    ]),
    sheet([
      ['Signature', 'open'],
      ['Name', 'Ana Example'],
    ]),
    deck('Ana Example has signed the lease'),
  ];
  for (const file of free)
    await t.test(JSON.stringify(file).slice(0, 80), async () => void (await make(file)));
});

test('unsign.word.look: `/s/` in a paragraph of any look is one, and goes by an order', async (t) => {
  const looks: [string, string][] = [
    ['the level of the body', '<w:pPr><w:outlineLvl w:val="9"/></w:pPr>'],
    ['a heading', '<w:pPr><w:pStyle w:val="berschrift1"/></w:pPr>'],
  ];
  for (const [what, look] of looks)
    await t.test(what, async () => {
      const old = letter(`<w:p>${look}${run('By: /s/ Ana Example')}</w:p>`, 'Last words');
      await refused(changed(old, text(LOWER, null)), /This file is signed/);
      const { made } = await changed(old, text());
      assert.doesNotMatch(await wordOf(made), /Ana Example/);
      assert.match(await wordOf(made), /By:/);
    });
  // Level 9 with a name behind a caption is an ordinary line too.
  const body = letter(`<w:p>${looks[0]?.[1] ?? ''}${run('Signature: Ana Example')}</w:p>`);
  await refused(changed(body, text(LOWER, null)), /This file is signed/);
});
test('unsign.sheet.long: `/s/` at the end, at the begin and in the middle of a long cell is one', async (t) => {
  const words = 'The parties agree on all points above and below. '.repeat(6);
  for (const cell of [
    `${words}/s/ Ana Example`,
    `/s/ Ana Example, ${words}`,
    `${words}/s/ Ana Example\n${words}`,
  ])
    await t.test(cell.replace(words, '... ').slice(0, 40), async () => {
      const old = oneSheet([...PRICES, [cell]]);
      await refused(changed(old, cells(null)), /This file is signed/);
      const { made } = await changed(old, cells());
      assert.doesNotMatch(inCells(made), /Ana Example/);
      assert.match(inCells(made), /The parties agree/);
    });
});

test('unsign.brackets: words in brackets behind a name stay, and a day in them goes with it', async (t) => {
  const cases: [line: string, left: string][] = [
    ['Signature: Ana Example (subject to the annex)', 'Signature: (subject to the annex)'],
    [
      'Signature: Ana Example (deposit of $500 received on 4 March 2026)',
      'Signature: (deposit of $500 received on 4 March 2026)',
    ],
    ['Signature: Ana Example (Tenant), 4 March 2026', 'Signature: (Tenant),'],
    ['By: /s/ Ana Example (Tenant), 4 March 2026', 'By: (Tenant),'],
    ['Signature: Ana Example (4 March 2026)', 'Signature:'],
    ['Signature: Ana Example (signed electronically on 4 March 2026)', 'Signature:'],
  ];
  const tight = (s: string): string => s.replaceAll(/\s+/g, ' ').trim();
  for (const [line, left] of cases)
    await t.test(line, async () => {
      await refused(changed(letter(line), text(LOWER, null)), /This file is signed/);
      const { made } = await changed(letter(line), text());
      assert.equal(tight((await wordOf(made)).split('[p3]')[1] ?? ''), left);
      const { made: book } = await changed(oneSheet([...PRICES, [line]]), cells());
      assert.ok(tight(inCells(book)).includes(`>${left}`), left);
    });
});

test('unsign.sheet.amount: an amount near a place for a day stays, and a day is told by the days of its workbook', async (t) => {
  const amount = [['Signature', 'Ana Example', 'Date', null, 45000]] satisfies Rows;
  const { made, answer } = await changed(oneSheet([...PRICES, ...amount]), cells());
  assert.match(inCells(made), /<v>45000<\/v>/);
  assert.equal(all(answer, 'takenOut').length, 1);
  for (const [date1904, v] of [
    [false, 46085],
    [true, 44623],
  ] as const)
    await t.test(`from ${date1904 ? 1904 : 1900}`, async () => {
      const day = { v, z: 'yyyy-mm-dd' };
      const old = oneSheet([...PRICES, ['Signature', 'Ana Example', 'Date', null, day]], {
        book: { date1904 },
      });
      const { made, answer } = await changed(old, cells());
      assert.doesNotMatch(inCells(made), new RegExp(`<v>${v}`));
      assert.match(all(answer, 'takenOut').join(), /2026-03-04/);
    });
});

test('unsign.sheet.places: a cell that does not say its place counts, as a signature and as one that shows the same text', async (t) => {
  await t.test('a signature in such a sheet', async () => {
    const old = oneSheet([...PRICES, ['Signature', 'Ana Example']], { book: { style: 'bare' } });
    await refused(changed(old, cells(null)), /This file is signed: "Data!B5"/);
    const { made } = await changed(old, cells());
    assert.doesNotMatch(inCells(made), /Ana Example/);
  });
  await t.test('the same text on a hidden sheet', async () => {
    const main = [...PRICES, ['Signature', 'Ana Example']];
    const both = makeBook({
      sheets: [
        { name: 'Data', rows: main },
        { name: 'Directory', rows: [['Ana Example']], state: 'hidden' },
      ],
    });
    const xml = partsOf(both).get('xl/worksheets/sheet2.xml') ?? '';
    const old = withPart(both, 'xl/worksheets/sheet2.xml', xml.replace(' r="A1"', ''));
    assert.doesNotMatch(partsOf(old).get('xl/worksheets/sheet2.xml') ?? '', /r="A1"/);
    const { made } = await changed(old, cells());
    const [data, directory] = await Promise.all(
      ['Data', 'Directory'].map(async (name) => (await (await openBook(made)).sheet(name))?.grid),
    );
    assert.equal(directory?.textOf(directory.find(1, 1)), 'Ana Example');
    assert.equal(data?.textOf(data.find(5, 2)) ?? '', '');
  });
});

test('made.large: a file that the keeper could not read back is not made at all', async (t) => {
  assert.ok(LIMITS.madeBytes <= MAX_READ_BYTES);
  const limits: { madeBytes: number } = LIMITS;
  const was = limits.madeBytes;
  t.after(() => void (limits.madeBytes = was));
  limits.madeBytes = 500;
  await refused(changed(letter('Last words'), text(LOWER, null)), /larger than/, 'too_large');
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
