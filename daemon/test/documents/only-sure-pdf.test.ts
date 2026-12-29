import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDict, PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { DocFault } from '../../src/documents/limits.ts';
import { checkFilled } from '../../src/documents/pdf/compare.ts';
import { valuesIn } from '../../src/documents/pdf/read.ts';
import { refuses } from './support/books.ts';
import { asks, carried, fill, fillSigned, over, placeOf } from './support/hands.ts';
import { madeForm } from './support/made.ts';
import type { Answer } from './support/signed-corpus.ts';

const NAME = 'Ana Example';
type Draw = (pdf: PDFDocument) => void;
const says =
  (...lines: string[]): Draw =>
  (pdf) =>
    lines.forEach((l, i) => void pdf.getPage(0).drawText(l, { x: 50, y: 300 - i * 20, size: 10 }));
interface Case {
  name: string;
  is: Answer;
  bytes: Promise<Buffer>;
  /** Fields that an order may empty, and how many drawings it may take off the page. */
  gone?: string[];
  off?: number;
}
const field = (is: Answer, caption: string, typed: string, more: Draw = () => undefined): Case => ({
  ...{ name: `${typed} at ${caption}`, is, gone: is === 'signed' ? ['q1'] : [] },
  bytes: asks(['Amount', caption], { q0: '100', q1: typed }, more),
});
const cases: Case[] = [
  field('signed', 'Signature', NAME),
  field('signed', 'Signature of tenant', `${NAME}, 4 March 2026`),
  field('signed', 'Remarks', `/s/ ${NAME}`),
  // The words before it are of the owner, and a field is emptied as a whole.
  field('cannot tell', 'Remarks', `The keys are here. /s/ ${NAME}`),
  field('cannot tell', 'Signature', 'ana example'),
  field('cannot tell', 'Signature', 'AE'),
  field('cannot tell', 'Signatory', NAME),
  field('cannot tell', 'Initial', 'J'),
  ...['Pending', 'Required', 'Not Received', 'Yes', 'To Follow', 'Siehe Anlage', 'Ausstehend'].map((w) =>
    field('not signed', 'Signature', w),
  ),
  field('not signed', 'Signature status', 'Pending'),
  field('not signed', 'Signature required', 'Yes'),
  field('not signed', 'Firma', 'Muster Bau GmbH', says('Los 3: Malerarbeiten')),
  field('not signed', 'Firma', 'Muster Bau GmbH', says('Los Angeles', 'Del Mar')),
  {
    ...{ name: 'two pen marks on one line', is: 'signed', off: 2 },
    bytes: madeForm((pdf) => {
      says('Signature ____________________ Date ____________________')(pdf);
      over(pdf, 'Ink', [110, 298, 190, 320]);
      over(pdf, 'Ink', [250, 298, 310, 320]);
    }),
  },
  {
    ...{ name: 'a drawing at no place', is: 'cannot tell' },
    bytes: asks(['Amount', 'Signature'], {}, (pdf) => over(pdf, 'Ink', [300, 100, 420, 140])),
  },
  {
    ...{ name: 'a drawing at its place and one elsewhere', is: 'signed', off: 1 },
    bytes: asks(['Amount', 'Signature'], {}, (pdf) => {
      over(pdf, 'Ink', placeOf(1));
      over(pdf, 'Stamp', [300, 100, 460, 130], 'PAID');
    }),
  },
];

test('signs.pdf: no text that reads as a signature comes into a field of a form that nobody has signed', async () => {
  const old = await asks(['Amount', 'Remarks'], { q0: '100' });
  for (const text of [`/s/ ${NAME}`, `All is well. /s/ ${NAME}`, `Digitally signed by ${NAME}`]) {
    await refuses(
      fill(old, { q1: text }),
      /reads as a signature, which goes in when the owner tells you to sign/,
      'needs_app',
    );
    // The checker, with a writer that lets it through.
    const { next } = await fill(old, { q1: 'x' });
    await refuses(checkFilled(old, next, { q1: text }), /would hold a signature/, 'tool_failed');
  }
  const toSign = await asks(['Amount', 'Signature']);
  const { next } = await fill(toSign, { q0: '5' });
  await refuses(checkFilled(toSign, next, { q1: NAME }), /only the owner fills in/, 'tool_failed');
  for (const text of [`Call ${NAME}`, NAME, `${NAME} has signed the other copy.`]) {
    const { next } = await fill(old, { q1: text });
    assert.equal((await valuesIn(next)).get('q1'), text);
  }
});
test('signs.pdf: what the owner calls blank may be written again as it stands, and no other name', async () => {
  const old = await asks(['Amount', 'Remarks'], { q0: '100', q1: `/s/ ${NAME}` });
  const change = (q1: string): Promise<unknown> =>
    carried(old, { op: 'fill', fields: { q0: '5', q1 }, onSigned: 'blank' });
  await change(`/s/ ${NAME}`);
  await refuses(change('/s/ Ben Example'), /reads as a signature/, 'needs_app');
});

/** What lies over the pages beside the fields. */
async function marksOf(bytes: Buffer): Promise<number> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return pdf.getPages().reduce((sum, page) => {
    const all = page.node.Annots();
    const own = (all?.asArray() ?? []).filter((_, i) => {
      const d = all?.lookup(i);
      return d instanceof PDFDict && String(d.lookup(PDFName.of('Subtype'))) !== '/Widget';
    });
    return sum + own.length;
  }, 0);
}
test('signed.only_sure.pdf: an order takes nothing out of a form but what is surely a signature', async () => {
  const wrong: string[] = [];
  for (const { name, is, bytes, gone = [], off = 0 } of cases) {
    const say = (isSo: boolean, what: string): void => void (isSo || wrong.push(`${name}: ${what}`));
    const old = await bytes;
    const [was, marks] = [await valuesIn(old), await marksOf(old)];
    const own = was.has('q0') ? 'q0' : 'name';
    const free = await fill(old, { [own]: '5' }).catch((e: unknown) => {
      if (e instanceof DocFault && e.code === 'conflict') return null;
      throw new Error(name, { cause: e });
    });
    say((free === null) === (is === 'signed'), free === null ? 'is held as signed' : 'is not held');
    const ordered = await fillSigned(old, { [own]: '5' });
    for (const { next, answer } of free === null ? [ordered] : [free, ordered]) {
      const notes = (answer['notes'] as string[]).join('\n');
      const isTold = notes.includes('Nobody can tell from here whether somebody has signed');
      say(isTold === (is === 'cannot tell'), `the notes are: ${notes}`);
      say(notes.includes('signed again') === (is === 'signed'), `the notes are: ${notes}`);
      const wanted = new Map([...was].map(([k, v]) => [k, gone.includes(k) ? '' : v]));
      assert.deepEqual(await valuesIn(next), wanted.set(own, '5'), name);
      say((await marksOf(next)) === marks - off, `${await marksOf(next)} of ${marks} drawings are left`);
      say(
        (answer['takenOut'] as string[]).length === gone.length + off,
        `out: ${JSON.stringify(answer['takenOut'])}`,
      );
      if (off === 2) say(/the old signature and its day are not in it/.test(notes), notes);
    }
  }
  assert.deepEqual(wrong, []);
});
