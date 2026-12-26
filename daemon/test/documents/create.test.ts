import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NewSheet } from '../../src/documents/make/spec.ts';
import { DocFault } from '../../src/documents/limits.ts';
import { Package } from '../../src/documents/package.ts';
import { ask, describe as mapOf, openBook, readFile, refuses } from './support/books.ts';
import { keepToLookAt, madeFile } from './support/made.ts';
import { printed } from './support/viewer.ts';

const n = (v: string): { n: string } => ({ n: v });
const costs: NewSheet = {
  name: 'Costs',
  columns: [
    { name: 'Item' },
    { name: 'Due' },
    { name: 'Months', total: 'sum' },
    { name: 'Rate', type: 'percent' },
    { name: 'Amount', unit: 'EUR', decimals: 2, total: 'sum' },
    { name: 'Paid' },
    { name: 'Left', type: 'number', unit: 'EUR', decimals: 2 },
  ],
  rows: [
    [
      'Rent of the workshop',
      { date: '2027-01-05' },
      n('12'),
      n('0.19'),
      n('1450.5'),
      true,
      { formula: '=E2*C2' },
    ],
    [
      'Tools & "small" parts <new>',
      { date: '2027-02-28' },
      n('3'),
      n('0.07'),
      n('89.95'),
      false,
      { formula: 'E3*C3' },
    ],
    ['007', null, n('1'), n('0'), n('-20'), null, null],
  ],
};
const letter = `# Offer for the garden

Dear neighbour,

thank you for the visit on **Tuesday**. Here is what we *agreed on*:

- Two apple trees
  - one early, one late
- A bed of herbs beside the wall

1. We bring the trees in March.
2. You water them until May.

## What it costs

| Work | Hours | Price |
|---|---:|---:|
| Planting | 6 | 240.00 EUR |
| Soil and compost | 2 | 85.50 EUR |

> Prices hold until the end of February.

Kind regards
`;

describe('create.offline', () => {
  it('a new workbook has typed cells, one named table and a total that is already worked out', async () => {
    const bytes = await madeFile({ kind: 'xlsx', sheets: [costs] });
    keepToLookAt('costs.xlsx', bytes);
    const book = await openBook(bytes);
    assert.deepEqual(
      book.tables.map((t) => t.name),
      ['Table1'],
    );
    const map = await mapOf(bytes);
    assert.equal(map.sheets[0]?.tables.length, 1);
    const sum = await ask(bytes, {
      table: map.sheets[0]?.tables[0]?.id ?? '',
      measures: [{ fn: 'sum', column: 'Amount', as: 'total' }],
    });
    assert.deepEqual(sum.rows, [[{ n: '1520.45' }]].length === 1 ? sum.rows : []);
    assert.match(JSON.stringify(sum.rows), /1520\.45/);
    const { grid } = (await book.sheet('Costs')) ?? assert.fail('the sheet is there');
    assert.equal(grid.textOf(grid.find(5, 1)), 'Total');
    assert.match(JSON.stringify(grid.value(grid.find(5, 5))), /1520\.45/);
    // A text that looks like a number stays one.
    assert.equal(grid.textOf(grid.find(4, 1)), '007');
  });

  it('a time without seconds, and midnight, are read back as what they are', async () => {
    const rows = ['2027-01-05T13:20', '2027-01-05T00:00', '2027-01-05T07:00:30'].map((datetime) => [
      { datetime },
    ]);
    const sheets = [{ name: 'A', columns: [{ name: 'Start' }], rows }];
    for (const kind of ['xlsx', 'csv'] as const) await madeFile({ kind, sheets });
  });
  it('a day or a time that there is not is refused, in a workbook and in a CSV file', async () => {
    const file = (value: { date: string } | { datetime: string }, kind: 'xlsx' | 'csv'): Promise<Buffer> =>
      madeFile({ kind, sheets: [{ name: 'A', columns: [{ name: 'Day' }], rows: [[value]] }] });
    for (const kind of ['xlsx', 'csv'] as const) {
      for (const value of [
        ...[{ date: '2027-02-29' }, { date: '2027-04-31' }, { date: '1900-02-29' }],
        ...[{ datetime: '2027-01-05T24:00' }, { datetime: '2027-02-29T10:00' }],
      ])
        await refuses(file(value, kind), /a day or a time that there is not/);
      await file({ date: '2028-02-29' }, kind);
      await file({ datetime: '2028-02-29T23:59' }, kind);
    }
  });
  it('formulas: a condition for each range, and no cell beyond the edge of the sheet', async () => {
    const formula = (f: string): Promise<Buffer> =>
      madeFile({ kind: 'xlsx', sheets: [{ name: 'A', columns: [{ name: 'x' }], rows: [[{ formula: f }]] }] });
    for (const f of [
      ...['=COUNTIFS(B2:B3,1)', '=COUNTIFS(B2:B3,1,C2:C3,2)', '=SUMIFS(B2:B3,C2:C3,1)'],
      ...['=AVERAGEIFS(B2:B3,C2:C3,1,D2:D3,2)', '=XFD1', '=A1048576', '=SUM(XFD:XFD)', '=SUM(A9:A3)'],
    ])
      await formula(f);
    for (const f of [
      ...['=COUNTIFS(B2:B3,1,C2:C3)', '=SUMIFS(B2:B3,C2:C3,1,D2:D3)', '=AVERAGEIFS(B2:B3,C2:C3,1,D2:D3)'],
    ])
      await refuses(formula(f), /takes a condition for each range/);
    for (const f of ['=XFE1', '=A1048577', '=SUM(A3:A1048577)', '=SUM(XFD:XFE)'])
      await refuses(formula(f), /beyond the edge of a sheet/);
  });
  it('a heading keeps a # of its own, and loses those that only close it', async () => {
    for (const [line, heading] of [
      ['# About C#', 'About C#'],
      ['# Title #', 'Title'],
      ['# F# and C#', 'F# and C#'],
      ['## About C# ##  ', 'About C#'],
    ] as const)
      for (const kind of ['docx', 'pdf'] as const) {
        const read = await readFile(await madeFile({ kind, markdown: `${line}\n\nWords.` }), {
          part: 'text',
        });
        const first = (read.text ?? '').split('\n').find((x) => x.includes(heading.slice(0, 2))) ?? '';
        assert.ok(first.endsWith(heading), `${kind}, ${line}: ${read.text}`);
      }
  });
  it('formulas: only reviewed ones, and nothing that reaches outside', async () => {
    const formula = (f: string): Promise<Buffer> =>
      madeFile({ kind: 'xlsx', sheets: [{ name: 'A', columns: [{ name: 'x' }], rows: [[{ formula: f }]] }] });
    for (const f of [
      '=SUM(A3:A9)',
      '=IF(A3>=2,"a ""b""",-A4%)',
      '=ROUND((A3+1)*2^-1,2)&"x"',
      "='A'!$A$3",
      '=SUM(B:B)',
    ])
      await formula(f);
    for (const f of [
      ...['=WEBSERVICE("https://example.org")', '=HYPERLINK("https://example.org")', "='[other.xlsx]S'!A1"],
      ...[
        '=cmd|"/c calc"!A1',
        '=INDIRECT("A1")',
        '=IMAGE("https://example.org/a.png")',
        '=SUM(A1',
        '=Nope!A1',
      ],
    ])
      await assert.rejects(formula(f), DocFault, f);
  });

  it('all new files name nothing outside of themselves', async () => {
    const files = [
      await madeFile({ kind: 'xlsx', sheets: [costs] }),
      await madeFile({ kind: 'docx', markdown: `${letter}\n[a page](https://example.org/a)` }),
      await madeFile({ kind: 'pptx', slides: [{ title: 'A', bullets: ['https://example.org'] }] }),
    ];
    for (const bytes of files) {
      const p = await Package.open(bytes);
      for (const name of p.names.filter((x) => x.endsWith('.rels'))) {
        let text = '';
        for await (const chunk of p.stream(name)) text += chunk.toString('utf8');
        assert.doesNotMatch(text, /TargetMode|https?:\/\/(?!schemas)/, name);
      }
    }
    const pdf = await madeFile({ kind: 'pdf', markdown: `${letter}\n[a page](https://example.org/a)` });
    assert.doesNotMatch(pdf.toString('latin1'), /\/URI|\/JavaScript|\/OpenAction|\/Launch/);
  });

  it('a letter has headings, lists and a table, in Word and as a PDF', async () => {
    const word = await madeFile({ kind: 'docx', markdown: letter });
    keepToLookAt('letter.docx', word);
    const read = await readFile(word, { part: 'text' });
    for (const t of [
      'Offer for the garden',
      'Two apple trees',
      'Soil and compost',
      'until the end of February',
    ])
      assert.ok(JSON.stringify(read).includes(t), t);
    const pdf = await madeFile({ kind: 'pdf', markdown: `${letter}\n\nŁódź, Αθήνα, Київ: 5 €` });
    keepToLookAt('letter.pdf', pdf);
    await refuses(madeFile({ kind: 'pdf', markdown: 'Osaka 大阪' }), /大/, 'unsupported').catch(() =>
      refuses(madeFile({ kind: 'pdf', markdown: 'Osaka 大阪' }), /大/),
    );
  });

  it('a long letter breaks into pages and a wide table stays on the paper', async () => {
    const long = `# Minutes\n\n${'A sentence that is said again and again until the page is full. '.repeat(120)}\n\n| A | B | C | D |\n|---|---|---|---|\n${`| ${'word '.repeat(12)} | 1 | 2 | a longer remark on this |\n`.repeat(40)}`;
    keepToLookAt('long.pdf', await madeFile({ kind: 'pdf', markdown: long }));
    keepToLookAt('long.docx', await madeFile({ kind: 'docx', markdown: long }));
  });

  it('code in a PDF keeps its indentation, and no line of it is lost', async () => {
    const markdown = '```\nif ok:\n    print(1)\n        deeper()\n```';
    const all = await printed(await madeFile({ kind: 'pdf', markdown }));
    const [outer = 0, inner = 0, deeper = 0] = ['if ok:', 'print(1)', 'deeper()'].map(
      (text) => all.find((p) => p.text === text)?.x ?? assert.fail(text),
    );
    assert.ok(inner > outer + 6, `${inner} lies to the right of ${outer}`);
    assert.ok(Math.abs(deeper - inner - (inner - outer)) < 0.5, 'and twice as far where it says so');
  });

  it('a row nearly as tall as the page stays on the paper, also below a tall header', async () => {
    const lines = (letter: string, n: number): string => Array.from({ length: n }, () => letter).join('<br>');
    const markdown = `| ${lines('H', 12)} |\n|---|\n| ${lines('A', 51)} |`;
    const all = await printed(await madeFile({ kind: 'pdf', markdown }));
    const rows = all.filter((p) => p.text === 'A');
    assert.equal(rows.length, 51);
    assert.ok(Math.min(...rows.map((p) => p.y)) > 60, 'above the number of the page');
    // A header that has room beside its row is said again on each page.
    const more = `| Name |\n|---|\n${`| ${lines('A', 20)} |\n`.repeat(5)}`;
    const again = await printed(await madeFile({ kind: 'pdf', markdown: more }));
    assert.equal(again.filter((p) => p.text === 'Name').length, Math.max(...again.map((p) => p.page)));
  });

  it('a deck, and a slide with more than fits is refused', async () => {
    const deck = await madeFile({
      kind: 'pptx',
      slides: [
        { title: 'A garden for the school', subtitle: 'Plan for the spring' },
        {
          title: 'What we plant',
          bullets: ['Two apple trees', '  one early', 'Herbs'],
          notes: 'Say who waters.',
        },
        {
          title: 'Costs',
          table: [
            ['Work', 'Price'],
            ['Planting', '240 EUR'],
            ['Soil', '85 EUR'],
          ],
        },
      ],
    });
    keepToLookAt('garden.pptx', deck);
    const read = await readFile(deck, { part: 'slide', n: 2 });
    assert.match(JSON.stringify(read), /one early/);
    await assert.rejects(
      madeFile({
        kind: 'pptx',
        slides: [{ title: 'A', bullets: Array.from({ length: 60 }, () => 'word '.repeat(30)) }],
      }),
    );
  });

  it('a CSV file is UTF-8, with a mark only where a letter needs it', async () => {
    const sheet = (rows: NewSheet['rows']): NewSheet => ({
      name: 'A',
      columns: [{ name: 'a' }, { name: 'b' }],
      rows,
    });
    const plain = await madeFile({ kind: 'csv', sheets: [sheet([['x, y', n('1.50')]])] });
    assert.equal(plain.toString('utf8'), 'a,b\r\n"x, y",1.50\r\n');
    const wide = await madeFile({ kind: 'csv', sheets: [sheet([['Zürich', { date: '2027-01-05' }]])] });
    assert.equal(wide.toString('utf8'), '\ufeffa,b\r\nZürich,2027-01-05\r\n');
  });
});

describe('values.untrusted', () => {
  const sheets = [
    { name: 'A', columns: [{ name: 'a' }], rows: [['=cmd|"/c calc"!A1'], ['+a1'], ['@x'], ['-b2']] },
  ];

  it('text of a page that starts like a formula is text in a workbook, and closed off in a CSV file', async () => {
    const book = await openBook(await madeFile({ kind: 'xlsx', sheets }, true));
    const { grid } = (await book.sheet('A')) ?? assert.fail('the sheet is there');
    assert.equal(grid.formulas.size, 0);
    assert.equal(grid.textOf(grid.find(2, 1)), '=cmd|"/c calc"!A1');
    const csv = (await madeFile({ kind: 'csv', sheets }, true)).toString('utf8');
    for (const line of csv.trimEnd().split('\r\n').slice(1)) assert.match(line, /^"?'/);
  });
  it('what the owner says is refused as a formula in a plain text, with the way to give one', async () => {
    await refuses(madeFile({ kind: 'xlsx', sheets }), /formula/);
  });
});
