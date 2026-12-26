import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDict, PDFDocument, PDFName, type PDFObject, type PDFRef, PDFString } from '@cantoo/pdf-lib';
import { library, loaded } from '../../src/documents/pdf/library.ts';
import { pagesOf } from '../../src/documents/pdf/pages.ts';
import { valuesIn } from '../../src/documents/pdf/read.ts';
import { fill } from './support/hands.ts';
import { madeForm } from './support/made.ts';

const startOf = (file: Buffer): string =>
  /startxref\s+(\d+)\s+%%EOF\s*$/.exec(file.toString('latin1'))?.[1] ?? assert.fail('it has an index');
/** Puts bytes behind a file, and its old index stays the one that counts. */
const behind = (file: Buffer, text: string, start = startOf(file)): Buffer =>
  Buffer.concat([file, Buffer.from(`${text}\nstartxref\n${start}\n%%EOF\n`, 'latin1')]);
const object = (ref: PDFRef, body: string): string =>
  `\n${ref.objectNumber} ${ref.generationNumber} obj\n${body}\nendobj`;
const stream = (dict: string, body: string): string =>
  `<<${dict}/Length ${body.length}>>\nstream\n${body}\nendstream`;

const packed = async (file: Buffer): Promise<Buffer> =>
  Buffer.from(
    await (await PDFDocument.load(file)).save({ useObjectStreams: true, updateFieldAppearances: false }),
  );
/** The field for the town, as it was when another one stood in it. */
async function outdated(file: Buffer): Promise<{ ref: PDFRef; body: string }> {
  const { dict, ref } = (await PDFDocument.load(file)).getForm().getTextField('town').acroField;
  dict.set(PDFName.of('V'), PDFString.of('Wien'));
  return { ref, body: dict.toString() };
}
async function townIn(file: Buffer, isAdded = false): Promise<string | undefined> {
  const pdf = await loaded(await library(), file, isAdded);
  assert.equal(pdf.getPageCount(), 1);
  assert.equal(pdf.getForm().getFields().length, 5);
  return pdf.getForm().getTextField('town').getText();
}

describe('a PDF that has objects twice', () => {
  it('the value that its index names is the one that counts, not the last one in the file', async () => {
    const form = await madeForm();
    const { next: later } = await fill(form, { town: 'Linz' });
    const files: [string, Buffer, string][] = [
      ['a table', form, 'Graz'],
      ['a table for each change', later, 'Linz'],
      ['a stream', await packed(form), 'Graz'],
    ];
    for (const [what, file, town] of files) {
      const { ref, body } = await outdated(file);
      const alone = behind(file, object(ref, body));
      const head = `${ref.objectNumber} 0 `;
      const many = stream(`/Type/ObjStm/N 1/First ${head.length}`, head + body);
      const inStream = behind(file, `\n900 0 obj\n${many}\nendobj`);
      for (const old of [alone, inStream]) {
        assert.equal((await valuesIn(old)).get('town'), town, what);
        for (const isAdded of [true, false]) assert.equal(await townIn(old, isAdded), town, what);
      }
      const { next } = await fill(alone, { name: 'Ana Moreau' });
      const values = await valuesIn(next);
      assert.deepEqual([values.get('name'), values.get('town')], ['Ana Moreau', town], what);
    }
  });

  it('a page and the root of the file are those that count as well, and the form can be filled', async () => {
    const form = await madeForm();
    const pdf = await PDFDocument.load(form);
    const root = pdf.context.trailerInfo.Root as PDFRef;
    const cases: [string, PDFRef, string][] = [
      ['a drawing in the place of a page', pdf.getPage(0).ref, stream('', 'q Q')],
      [
        'a root without a form',
        root,
        `<</Type/Catalog/Pages ${String(pdf.catalog.get(PDFName.of('Pages')))}>>`,
      ],
    ];
    for (const [what, ref, body] of cases) {
      const old = behind(form, object(ref, body));
      assert.equal(await townIn(old), 'Graz', what);
      const { next } = await fill(old, { town: 'Linz' });
      assert.equal((await valuesIn(next)).get('town'), 'Linz', what);
      assert.equal(
        (await PDFDocument.load((await pagesOf(old, { keep: '1' })).bytes)).getPageCount(),
        1,
        what,
      );
    }
  });

  it('an object that a table hides from older viewers is found by the stream that has it', async () => {
    const form = await madeForm();
    const { ref, body } = await outdated(form);
    const root = (await PDFDocument.load(form)).context.trailerInfo.Root as PDFRef;
    const now = object(ref, body.replace('(Wien)', '(Linz)'));
    const place = Buffer.alloc(6);
    place.writeUInt8(1, 0);
    place.writeUInt32BE(form.length + 1, 1);
    const index = `/Type/XRef/Size 901/W [1 4 1]/Index [${ref.objectNumber} 1]`;
    const hidden = object(
      { objectNumber: 900, generationNumber: 0 } as PDFRef,
      stream(index, place.toString('latin1')),
    );
    const table = `\nxref\n${ref.objectNumber} 1\n0000000000 65535 f \ntrailer\n<</Size 901/Root ${String(root)}/Prev ${startOf(form)}/XRefStm ${form.length + now.length + 1}>>`;
    const at = form.length + now.length + hidden.length + 1;
    const old = behind(form, `${now}${hidden}${table}${object(ref, body)}`, String(at));
    assert.equal(await townIn(old), 'Linz');
  });

  it('bytes before the PDF do not move its places, and an index that does not hold is not followed', async () => {
    const form = await madeForm();
    const { ref, body } = await outdated(form);
    const old = behind(form, object(ref, body));
    assert.equal(await townIn(Buffer.concat([Buffer.from('sent by post\n'), old])), 'Graz');
    // Where the index is wrong, viewers go by the order in the file, and so does the change.
    const wrong = [
      behind(form, object(ref, body), '7'),
      Buffer.from(old.toString('latin1').replace(/(?<=\n)0000000\d{3}(?= 00000 n)/, '0000000001'), 'latin1'),
    ];
    for (const file of wrong) {
      assert.notDeepEqual(file, old);
      assert.equal(await townIn(file), 'Wien');
      const pdf = await loaded(await library(), file, true);
      const all: PDFObject[] = pdf.context.enumerateIndirectObjects().map(([, x]) => x);
      assert.equal(all.filter((x) => x instanceof PDFDict && x === pdf.catalog).length, 1);
    }
  });
});
