import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDict, type PDFDocument, PDFHexString, PDFName, type PDFRef, PDFString } from '@cantoo/pdf-lib';
import type { JsonObject } from '@xinu/proto';
import { ownersPart, valuesIn } from '../../src/documents/pdf/read.ts';
import { refuses } from './support/books.ts';
import { asks, fill, fillSigned, over, placeOf, wholeOf } from './support/hands.ts';
import { madeForm } from './support/made.ts';

const notesOf = (answer: JsonObject): string => (answer['notes'] as string[]).join('\n');
const outOf = (answer: JsonObject): string => (answer['takenOut'] as string[]).join('\n');
const isSigned = /This file is signed: /;
const words = ['Amount', 'Signature'];
/** Lines of 60 short steps, as a pen on a tablet writes them. */
const steps = (l: number, b: number, wide: number, high: number): string =>
  `q 1 w ${Array.from({ length: 60 }, (_, i) => `${(l + (i * wide) / 60).toFixed(2)} ${(b + (high / 2) * (1 + Math.sin(i / 3))).toFixed(2)} ${i === 0 ? 'm' : 'l'}`).join(' ')} S Q`;
/** Gives a field or a remark this look. */
const looks = (pdf: PDFDocument, dict: PDFDict, content: string, wide = 120, high = 16): void => {
  const { context } = pdf;
  const font = context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' });
  const look = context.flateStream(content, {
    ...{ Type: 'XObject', Subtype: 'Form', BBox: [0, 0, wide, high] },
    Resources: { Font: { F1: font } },
  });
  dict.set(PDFName.of('AP'), context.obj({ N: context.register(look) }));
};
const NAME = 'BT /F1 10 Tf 4 4 Td (Robin Example) Tj ET';
/** A field for a signature that nobody has signed by any key. */
const signatureField = (pdf: PDFDocument, look?: string): void => {
  const { context } = pdf;
  const field = context.obj({
    ...{ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of('sig'), F: 4 },
    Rect: [50, 300, 170, 316],
  });
  if (look !== undefined) looks(pdf, field, look);
  const ref: PDFRef = context.register(field);
  pdf.getForm().acroForm.addField(ref);
  pdf.getPage(0).node.addAnnot(ref);
};
const ofOver = (pdf: PDFDocument, ref: PDFRef): PDFDict => pdf.context.lookup(ref, PDFDict);

describe('pdf.looks', () => {
  it('a signature that only the look of a field or a remark shows is found, and taken out by an order', async () => {
    const cases: Record<string, Buffer> = {
      'a pen line of many short steps in a text field': await asks(words, {}, (pdf) => {
        const [w] = pdf.getForm().getTextField('q1').acroField.getWidgets();
        assert.ok(w !== undefined);
        looks(pdf, w.dict, steps(5, 2, 100, 12));
      }),
      'the same in a field for a signature': await asks(['Amount'], {}, (pdf) =>
        signatureField(pdf, steps(5, 2, 100, 12)),
      ),
      'a name in the look of a field for a signature': await asks(['Amount'], {}, (pdf) =>
        signatureField(pdf, NAME),
      ),
      'a typed remark whose name stands only in its look': await asks(words, {}, (pdf) => {
        const note = ofOver(pdf, over(pdf, 'FreeText', placeOf(1), ''));
        note.delete(PDFName.of('Contents'));
        looks(pdf, note, NAME);
      }),
    };
    for (const [name, old] of Object.entries(cases)) {
      const why = (e: unknown): never => {
        throw new Error(name, { cause: e });
      };
      await refuses(fill(old, { q0: '2' }), isSigned, 'conflict').catch(why);
      const { next, answer } = await fillSigned(old, { q0: '2' }).catch(why);
      assert.match(notesOf(answer), /has to be signed again/, name);
      const { looks: left, drawn } = await ownersPart(next);
      assert.ok(
        ![...left.values()].some((l) => l.isDrawn || l.text.includes('Robin')) && drawn.length === 0,
        name,
      );
    }
  });
  it('a field that holds a request and shows a name is told of with a picture, and stays as it is', async () => {
    const old = await asks(words, { q1: 'Sign here' }, (pdf) => {
      const [w] = pdf.getForm().getTextField('q1').acroField.getWidgets();
      assert.ok(w !== undefined);
      looks(pdf, w.dict, NAME);
    });
    const { next, answer } = await fill(old, { q0: '2' });
    assert.match(notesOf(answer), /Nobody can tell from here whether somebody has signed: page 1/);
    assert.doesNotMatch(notesOf(answer), /Nothing was signed/);
    assert.equal((answer['pictures'] as string[]).length, 1);
    const { pictures } = await ownersPart(next);
    assert.deepEqual(
      [(await valuesIn(next)).get('q1'), pictures.get('q1')],
      ['Sign here', ['Robin Example']],
    );
  });
  it('a request in the look of an empty field, or its frame, is no signature', async () => {
    for (const look of ['BT /F1 8 Tf 4 4 Td (Click here to sign) Tj ET', 'q 1 w 1 1 118 14 re S Q'])
      await fill(await asks(['Amount'], {}, (pdf) => signatureField(pdf, look)), { q0: '2' });
  });
});

describe('pdf.over', () => {
  const paper = (more: (pdf: PDFDocument) => void): Promise<Buffer> =>
    madeForm((pdf) => {
      const page = pdf.getPage(0);
      for (const [i, w] of ['Name:', 'Address:', 'Phone:', 'Signature:'].entries())
        page.drawText(w, { x: 50, y: 440 - i * 40, size: 10 });
      more(pdf);
    });
  it('handwriting beside another caption is no signature, and stays also by an order', async () => {
    const old = await paper((pdf) => {
      for (const y of [440, 400, 360]) over(pdf, 'Ink', [110, y - 4, 220, y + 14]);
    });
    const { answer } = await fill(old, { name: 'Ana' });
    assert.ok(!notesOf(answer).includes('Nobody can tell'), notesOf(answer));
    const signed = await paper((pdf) => {
      for (const y of [440, 400, 360, 320]) over(pdf, 'Ink', [110, y - 4, 220, y + 14]);
    });
    await refuses(fill(signed, { name: 'Ana' }), isSigned, 'conflict');
    const { next, answer: said } = await fillSigned(signed, { name: 'Ana' });
    assert.equal((await wholeOf(next)).match(/\/Subtype \/Ink/g)?.length, 3);
    assert.equal(outOf(said), 'page 1, at "Signature" (drawn by hand)');
  });
  it('a stamp with words of its own stays, wherever they are written', async () => {
    const stamp =
      (key: 'Contents' | 'Name' | 'look', text: string) =>
      (pdf: PDFDocument): void => {
        const d = ofOver(pdf, over(pdf, 'Stamp', [300, 100, 460, 130]));
        if (key === 'Contents') d.set(PDFName.of(key), PDFHexString.fromText(text));
        if (key === 'Name') d.set(PDFName.of(key), PDFName.of(text));
        if (key === 'look') looks(pdf, d, `BT /F1 10 Tf 4 4 Td (${text}) Tj ET`, 160, 30);
      };
    for (const more of [
      stamp('Contents', 'PAID 12 Nov 2026, invoice 4711'),
      stamp('Contents', 'RECEIVED by the town hall'),
      stamp('Name', 'Approved'),
      stamp('look', 'PAID 12 Nov 2026'),
    ]) {
      const old = await asks(words, { q1: 'Robin Example' }, more);
      const { next, answer } = await fillSigned(old, { q0: '2' });
      assert.match(await wholeOf(next), /\/Stamp\b/);
      assert.ok(!outOf(answer).includes('page 1'), outOf(answer));
      assert.ok(!notesOf(answer).includes('Nobody can tell'), notesOf(answer));
    }
  });
  it('a stamp of an office stays where it lies on the signature or its day, which go', async () => {
    const named = (d: PDFDict, text: string): void => d.set(PDFName.of('Name'), PDFName.of(text));
    const says = (d: PDFDict, text: string): void =>
      d.set(PDFName.of('Contents'), PDFHexString.fromText(text));
    const put: [string, (d: PDFDict, pdf: PDFDocument) => void][] = [
      ['its name', (d) => named(d, 'Approved')],
      ['its name in a program', (d) => named(d, 'SBReceived')],
      ['its words', (d) => says(d, 'RECEIVED 12 Nov 2026')],
      ['its look', (d, pdf) => looks(pdf, d, 'BT /F1 10 Tf 4 4 Td (PAID) Tj ET')],
    ];
    for (const place of [1, 2])
      for (const [name, by] of put) {
        const old = await asks(
          ['Amount', 'Signature', 'Date'],
          { q1: 'Robin Example', q2: '1.1.2026' },
          (pdf) => by(ofOver(pdf, over(pdf, 'Stamp', placeOf(place))), pdf),
        );
        const { next } = await fillSigned(old, { q0: '2' });
        const now = await valuesIn(next);
        assert.deepEqual([now.get('q1'), now.get('q2')], ['', ''], name);
        assert.match(await wholeOf(next), /\/Stamp\b/, `${name}, over q${place}`);
      }
    // The picture of a signature under a name that a program has made up is one all the same.
    const old = await asks(words, {}, (pdf) => named(ofOver(pdf, over(pdf, 'Stamp', placeOf(1))), 'aXbYcQ'));
    assert.doesNotMatch(await wholeOf((await fillSigned(old, { q0: '2' })).next), /\/Stamp\b/);
  });
  it('one at no place for a signature is told of with a picture, and stays also by an order', async () => {
    const old = await asks(words, {}, (pdf) => over(pdf, 'Ink', [300, 100, 420, 140]));
    const { next, answer } = await fill(old, { q0: '2' });
    assert.match(await wholeOf(next), /\/Ink\b/);
    assert.match(
      notesOf(answer),
      /Nobody can tell from here whether somebody has signed: page 1: something drawn/,
    );
    assert.ok(!notesOf(answer).includes('Nothing was signed'));
    assert.equal((answer['pictures'] as string[]).length, 1);
    const { next: ordered, answer: said } = await fillSigned(old, { q0: '2' });
    assert.match(await wholeOf(ordered), /\/Ink\b/);
    assert.equal(outOf(said), '');
    assert.match(notesOf(said), /Nobody can tell from here whether somebody has signed: page 1/);
  });
  it('one below the end of a letter, or above a name in print, is no answer to those words', async () => {
    for (const [text, y] of [
      ['Yours sincerely,', 146],
      ['Robin Example', 86],
    ] as const) {
      const old = await asks(words, {}, (pdf) => {
        pdf.getPage(0).drawText(text, { x: 300, y, size: 10 });
        over(pdf, 'Ink', [300, 100, 420, 140]);
      });
      assert.match(notesOf((await fill(old, { q0: '2' })).answer), /Nobody can tell/, text);
    }
  });
});

describe('pdf.days', () => {
  /** Rows of a caption and its field, each this far below the one before. */
  const rows = (
    all: readonly (readonly [string, string])[],
    far = 30,
    more: (pdf: PDFDocument) => void = () => undefined,
  ): Promise<Buffer> =>
    madeForm((pdf) => {
      const [page, form] = [pdf.getPage(0), pdf.getForm()];
      for (const [i, [caption, value]] of all.entries()) {
        page.drawText(caption, { x: 50, y: 444 - i * far, size: 10 });
        const field = form.createTextField(`r${i}`);
        if (value !== '') field.setText(value);
        field.addToPage(page, { x: 140, y: 440 - i * far, width: 150, height: 16 });
      }
      form.updateFieldAppearances();
      more(pdf);
    });
  it('the day in the row above or below goes with the signature, whichever way both were made', async () => {
    const [name, day] = ['Robin Example', '1 Dec 2026'];
    const cases: Record<string, [Buffer, string]> = {
      below: [
        await rows([
          ['Signature', name],
          ['Date', day],
        ]),
        'r1',
      ],
      above: [
        await rows([
          ['Date', day],
          ['Signature', name],
        ]),
        'r0',
      ],
      drawn: [
        await rows(
          [
            ['Signature', ''],
            ['Date', day],
          ],
          30,
          (pdf) => over(pdf, 'Ink', [142, 440, 260, 456]),
        ),
        'r1',
      ],
      'both over the page': [
        await rows(
          [
            ['Signature', ''],
            ['Date', ''],
          ],
          30,
          (pdf) => {
            over(pdf, 'Ink', [142, 440, 260, 456]);
            over(pdf, 'FreeText', [142, 410, 260, 426], day);
          },
        ),
        'r1',
      ],
    };
    for (const [how, [old, field]] of Object.entries(cases)) {
      const { next, answer } = await fillSigned(old, { name: 'Ana' });
      assert.equal((await valuesIn(next)).get(field), '', how);
      assert.ok(!(await wholeOf(next)).includes(day), how);
      assert.match(notesOf(answer), /the old signature and its day are not in it/, how);
      assert.match(notesOf(answer), /Emptied as well, as it may belong to a signature: .*1 Dec 2026/, how);
    }
  });
  it('one behind another caption stays, and so does a printed one, and both are named', async () => {
    const other = await rows([
      ['Signature', 'Robin Example'],
      ['Phone', '0316'],
      ['Date', '1 Dec 2026'],
    ]);
    const far = await fillSigned(other, { name: 'Ana' });
    assert.equal((await valuesIn(far.next)).get('r2'), '1 Dec 2026');
    assert.match(notesOf(far.answer), /the old signature is not in it/);
    const printed = await rows([['Signature', 'Robin Example']], 30, (pdf) =>
      pdf.getPage(0).drawText('1 Dec 2026', { x: 320, y: 444, size: 10 }),
    );
    const { answer } = await fillSigned(printed, { name: 'Ana' });
    assert.match(
      notesOf(answer),
      /Near the old signature a day still stands in the copy: "1 Dec 2026", printed on page 1\./,
    );
    assert.match(notesOf(answer), /the old signature is not in it/);
  });
});

describe('pdf.said', () => {
  it('words that nobody writes but to sign count in every field, and a remark about a signature is named', async () => {
    for (const [caption, text] of [
      ['Accepted by', '/s/ Anna Muster'],
      ['Tenant', '/s/ Anna Muster'],
      ['Approved by', 'gez. Anna Muster'],
    ] as const) {
      const old = await asks(['Amount', caption], { q1: text });
      await refuses(fill(old, { q0: '9' }), isSigned, 'conflict');
      const { next, answer } = await fillSigned(old, { q0: '9' });
      assert.equal((await valuesIn(next)).get('q1'), '');
      assert.match(notesOf(answer), /signed again by Anna Muster/);
    }
    const old = await asks(['Amount', 'Remarks'], { q1: 'Signed by Anna Muster' });
    const { next, answer } = await fill(old, { q0: '9' });
    assert.equal((await valuesIn(next)).get('q1'), 'Signed by Anna Muster');
    assert.match(notesOf(answer), /page 1, in "q1": "Signed by Anna Muster"/);
  });
  it('captions that only sound like one ask for no signature and no day of one', async () => {
    const old = await asks(['Last', 'First', 'Initial', 'Place of signature', 'Date signed up', 'Amount'], {
      ...{ q0: 'Muster', q1: 'Anna', q2: 'J', q3: 'Graz', q4: '1 Dec 2026' },
    });
    const { next } = await fill(old, { q5: '9' });
    assert.deepEqual([...(await ownersPart(next)).owners.keys()], []);
  });
  it('the words of more languages ask for one', async () => {
    for (const caption of ['Namnteckning', 'Potpis', 'Al\u00e1\u00edr\u00e1s']) {
      const old = await asks(['Amount', caption], { q1: 'Anna Muster' });
      await refuses(fill(old, { q0: '9' }), isSigned, 'conflict');
    }
  });
  it('the small preview of a page and what a program keeps for itself are not in the copy', async () => {
    const old = await asks(words, { q1: 'Robin Example' }, (pdf) => {
      const { context } = pdf;
      const { node } = pdf.getPage(0);
      node.set(PDFName.of('Thumb'), context.register(context.flateStream('x', { Width: 1, Height: 1 })));
      const own = context.obj({ Illustrator: { Private: PDFString.of('the signed page') } });
      node.set(PDFName.of('PieceInfo'), own);
      pdf.catalog.set(PDFName.of('PieceInfo'), own);
    });
    const { next } = await fillSigned(old, { q0: '9' });
    assert.doesNotMatch(await wholeOf(next), /\/(Thumb|PieceInfo)\b|the signed page/);
  });
});
