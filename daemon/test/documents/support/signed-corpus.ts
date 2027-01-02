import { oneSheet } from '../../fixtures/workbooks/book.ts';
import type { SheetMade } from '../../fixtures/workbooks/book.ts';
import { makeWord, para, run, table } from '../../fixtures/workbooks/docs.ts';
import { withParts } from './signed-office.ts';

/**
 * What a file is, by the one rule for all kinds (R-548). `signed`: a caption for signing with a real mark. `cannot tell`:
 * something that code cannot judge. `not signed`: nothing is there but words, empty lines and names in print.
 */
export type Answer = 'signed' | 'cannot tell' | 'not signed';
/**
 * `gone`: all that an order may take out of it, each one behind the words that stay before it: `Signature: |Ana Example`.
 * `pictures`: the names of those that go.
 */
export interface Case {
  name: string;
  is: Answer;
  bytes: Buffer;
  gone: string[];
  pictures: string[];
}

export const NAME = 'Ana Example';
const RENT = 'The rent is 900 euro.';
const picture = (id: string, name = 'Picture 2'): string =>
  `<w:r><w:drawing><wp:inline xmlns:wp="wp"><wp:docPr id="1" name="${name}"/><a:graphic xmlns:a="a"><pic:pic xmlns:pic="p"><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphic></wp:inline></w:drawing></w:r>`;
const inPara = (...inner: string[]): string => `<w:p>${inner.join('')}</w:p>`;
const INK = inPara(picture('ink'));
const letter = (body: readonly string[]): Buffer => {
  const all = [para('Lease'), para(RENT), ...body.map((b) => (b.startsWith('<') ? b : para(b)))].join('');
  const ids = ['ink', 'logo'].filter((id) => all.includes(`r:embed="${id}"`));
  const media = ids.map((id) => ({
    ...{ id, type: 'image', part: `word/media/${id}.png`, content: id.toUpperCase() },
  }));
  const bytes = makeWord({ body: all });
  return media.length === 0 ? bytes : withParts(bytes, 'word/document.xml', media);
};
/** A box with a text, which stands within the paragraph that it hangs on. */
const box = (text: string): string =>
  `<w:r><w:pict><v:shape xmlns:v="v"><v:textbox><w:txbxContent>${para(text)}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;

type Words = [name: string, is: Answer, body: string[], gone?: string[], pictures?: string[]];
const WORDS: Words[] = [
  // Sure: a caption for signing, or a word that people and programs put before their name, together with a real mark.
  ['behind a colon', 'signed', [`Signature: ${NAME}`, 'Last words'], [`Signature: |${NAME}`]],
  [
    'with its day in the next line',
    'signed',
    [`Signature: ${NAME}`, 'Date: 4 March 2026', 'Last words'],
    [`Signature: |${NAME}`, 'Date: |4 March 2026'],
  ],
  ['typed on the line', 'signed', [`Tenant signature: ____${NAME}____`], [`Tenant signature: ____|${NAME}`]],
  ['by a program', 'signed', [`Digitally signed by ${NAME}`], [`|Digitally signed by ${NAME}`]],
  [
    'by a program with a day',
    'signed',
    [`Signed electronically by: ${NAME}, 4 March 2026`],
    [`|Signed electronically by: ${NAME}, 4 March 2026`],
  ],
  ['with /s/', 'signed', [`/s/ ${NAME}`], [`|/s/ ${NAME}`]],
  ['with /s/ behind By', 'signed', [`By: /s/ ${NAME}`], [`By: |/s/ ${NAME}`]],
  ['with /s/ behind a sentence', 'signed', [`I agree. /s/ ${NAME}`], [`I agree. |/s/ ${NAME}`]],
  ['with gez.', 'signed', ['Der Mieter: gez. Anna Muster'], ['Der Mieter: |gez. Anna Muster']],
  [
    'two that sign in one line',
    'signed',
    [`/s/ ${NAME}     /s/ Ben Example`],
    [`|/s/ ${NAME}`, '|/s/ Ben Example'],
  ],
  ['and somebody says what they are', 'signed', [`Signature: ${NAME}, Director`], [`Signature: |${NAME}`]],
  ['with a name that is a word as well', 'signed', ['Signature: John Brown'], ['Signature: |John Brown']],
  [
    'with a name that is a state as well',
    'signed',
    ['Signature: Mark Example'],
    ['Signature: |Mark Example'],
  ],
  [
    'below the day of the contract',
    'signed',
    ['Contract date: 1 May 2026', `Signature: ${NAME}`],
    [`Signature: |${NAME}`],
  ],
  [
    'one of two',
    'signed',
    [
      ...[`Signature of tenant: ${NAME}`, 'Date: 4 March 2026'],
      ...['Signature of landlord: Pending', 'Date: 5 March 2026'],
    ],
    [`Signature of tenant: |${NAME}`, 'Date: |4 March 2026'],
  ],
  [
    'in the next cell',
    'signed',
    [
      table([
        ['Signature', NAME],
        ['Place', 'Graz'],
      ]),
    ],
    [`Signature|${NAME}`],
  ],
  ['a picture behind its caption', 'signed', [inPara(run('Signature: '), picture('ink'))], [], ['ink']],
  ['a picture above its caption', 'signed', ['More', 'Text', INK, 'Signature of tenant'], [], ['ink']],
  // Between: nobody can tell from here, so it stays and is told.
  ['in small letters', 'cannot tell', ['Signature: ana example']],
  ['behind a dash', 'cannot tell', [`Signature - ${NAME}`]],
  ['one word', 'cannot tell', ['Signature: Muster']],
  ['initials', 'cannot tell', ['Initials: AE']],
  ['a name above its caption', 'cannot tell', [NAME, '(Signature)']],
  ['a name above the line', 'cannot tell', [NAME, '____________', 'Signature of Tenant']],
  ['a name below its caption', 'cannot tell', ['Signature:', NAME]],
  ['a name in a box', 'cannot tell', [inPara(run('Signature: '), box(NAME))]],
  ['a sentence that goes on after a name', 'cannot tell', [`Signed by ${NAME} and sent on.`]],
  [
    'a name in the column for it',
    'cannot tell',
    [
      table([
        ['Name', 'Signature'],
        ['Ben Example', NAME],
      ]),
    ],
  ],
  ['a picture below the end of a letter', 'cannot tell', ['Sincerely,', INK, NAME]],
  ['the same in German', 'cannot tell', ['Mit freundlichen Gr\u00fc\u00dfen', INK, 'Anna Muster']],
  ['a picture above a party', 'cannot tell', ['More', 'Text', INK, 'Tenant']],
  [
    'a picture above parties in a table',
    'cannot tell',
    [
      table([
        [INK, ''],
        ['Landlord', 'Tenant'],
      ]),
    ],
  ],
  ['a logo above an empty line', 'cannot tell', [inPara(picture('logo')), 'Signature: ____________']],
  ['one word and what they are', 'cannot tell', ['Signature: Mark, Tenant']],
  ['a name that ends as a word does', 'cannot tell', ['Signature: Mark Fleming']],
  ['a word that a list may not know', 'cannot tell', ['Signature: Zirkumflex']],
  ['a picture that is called so', 'cannot tell', [inPara(picture('ink', 'my signature.png'))]],
  ['a drawing by hand', 'cannot tell', [inPara(picture('ink', 'Ink 3'))]],
  // Surely not.
  [
    'a company in a German offer',
    'not signed',
    ['Los 3: Malerarbeiten', 'Firma: Muster Bau GmbH', 'Datum: 4.3.2026'],
  ],
  ['a company beside a town', 'not signed', ['Los Angeles', 'Firma: Muster Bau', 'Datum: 4.3.2026']],
  ['a sentence', 'not signed', ['Signed by both parties, the contract begins on 1 May.']],
  ...[
    ...['Pending', 'Required', 'Not Received', 'Yes', 'To Follow', 'See Attached', 'On File', 'Blue Ink'],
    ...[
      'Siehe Anlage',
      'Ausstehend',
      'Wird Nachgereicht',
      'Pendiente',
      'Ver Anexo',
      'En Attente',
      'Will Follow',
    ],
  ].map((w): Words => [`the word ${w}`, 'not signed', [`Signature: ${w}`, 'Date: 4 March 2026']]),
  ['what a program cannot do', 'not signed', ['Digital signature: Not Supported']],
  ['a name behind an empty line', 'not signed', [`Signature: ______ ${NAME}`, 'Date: 4 March 2026']],
  ['a name under an empty line', 'not signed', ['Signature: ____________', NAME]],
  [
    'names in print under empty lines',
    'not signed',
    [
      table([
        ['Signature: ________', 'Signature: ________'],
        [NAME, 'Ben Example'],
      ]),
    ],
  ],
  ['another thing of that name', 'not signed', ['Signature Dish: Paella Valenciana']],
  ['an empty line', 'not signed', ['Signature: ________', 'Date: ________']],
  ['the end of a letter', 'not signed', ['Kind regards', NAME]],
  ['a logo at the top', 'not signed', [inPara(picture('logo')), 'More', 'Text', 'Here', 'Signature: ____']],
];

type Rows = SheetMade['rows'];
const PRICES: Rows = [['Item', 'Price'], ['Tea', 4], ['Total', { v: 4, f: 'SUM(B2:B2)' }], []];
interface Over {
  id: 'ink' | 'logo';
  row: number;
  column: number;
}
const anchor = ({ id, row, column }: Over): string =>
  `<xdr:twoCellAnchor><xdr:from><xdr:col>${column}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${column}</xdr:col><xdr:colOff>9</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>9</xdr:rowOff></xdr:to><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Picture 1"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="${id}"/></xdr:blipFill></xdr:pic></xdr:twoCellAnchor>`;
/** The rows stand below a small table, from row 5 on. A picture counts its rows and columns from 0, as Excel does. */
function book(rows: Rows, over: readonly Over[] = []): Buffer {
  const all = [...PRICES, ...rows];
  if (over.length === 0) return oneSheet(all);
  const drawing = `<xdr:wsDr xmlns:xdr="x" xmlns:a="a" xmlns:r="r">${over.map(anchor).join('')}</xdr:wsDr>`;
  return withParts(
    withParts(oneSheet(all, { after: '<drawing r:id="d1"/>' }), 'xl/worksheets/sheet1.xml', [
      { id: 'd1', type: 'drawing', part: 'xl/drawings/drawing1.xml', content: drawing },
    ]),
    'xl/drawings/drawing1.xml',
    over.map(({ id }) => ({
      ...{ id, type: 'image', part: `xl/media/${id}.png`, content: id.toUpperCase() },
    })),
  );
}
const DAY = { v: 46085, z: 'yyyy-mm-dd' };
type Cells = [name: string, is: Answer, rows: Rows, gone?: string[], over?: Over[], pictures?: string[]];
const CELLS: Cells[] = [
  [
    'to the right, with its day',
    'signed',
    [
      ['Signature', NAME],
      ['Date', DAY],
    ],
    [`Signature|${NAME}`, 'Date|46085'],
  ],
  ['in one cell', 'signed', [[`Signature: ${NAME}`]], [`Signature: |${NAME}`]],
  ['with /s/ behind By', 'signed', [[`By: /s/ ${NAME}`]], [`By: |/s/ ${NAME}`]],
  ['with a picture', 'signed', [['Signature:', '']], [], [{ id: 'ink', row: 4, column: 1 }], ['ink']],
  ['below its caption', 'cannot tell', [['Signature'], [NAME]]],
  ['above its caption', 'cannot tell', [[NAME], ['(Signature)']]],
  [
    'in the column for it',
    'cannot tell',
    [
      ['Name', 'Signature'],
      ['Ben Example', NAME],
    ],
  ],
  ['in small letters', 'cannot tell', [['Signature', 'ana example']]],
  ['a picture above a party', 'cannot tell', [[], [], ['Tenant']], [], [{ id: 'ink', row: 5, column: 0 }]],
  ['a word of state', 'not signed', [['Signature:', 'Pending']]],
  [
    'a sentence in a column',
    'not signed',
    [
      ['Contract', 'Remark'],
      ['A-1', 'Signed by both parties'],
    ],
  ],
  [
    'a list of contracts',
    'cannot tell',
    [
      ['Contract', 'A-1'],
      ['Signed by', NAME],
      ['Value', 900],
    ],
  ],
  [
    'a company',
    'not signed',
    [
      ['Los 3', 'Malerarbeiten'],
      ['Firma', 'Muster Bau'],
      ['Datum', DAY],
    ],
  ],
  [
    'a table with other names',
    'not signed',
    [
      ['Contract', 'Signature', 'Cost Center'],
      ['A-1', 'yes', 'North Wing'],
      ['A-2', 'no', 'South Wing'],
    ],
  ],
  ['a logo elsewhere', 'not signed', [['Signature']], [], [{ id: 'logo', row: 0, column: 5 }]],
];

export const inWord: Case[] = WORDS.map(([name, is, body, gone = [], pictures = []]) => ({
  ...{ name, is, gone, pictures, bytes: letter(body) },
}));
export const inCells: Case[] = CELLS.map(([name, is, rows, gone = [], over, pictures = []]) => ({
  ...{ name, is, gone, pictures, bytes: book(rows, over) },
}));
