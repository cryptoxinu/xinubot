import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { type FieldValues, fillPdf, pagesOf } from '../../src/documents/pdf/change.ts';
import { valuesIn } from '../../src/documents/pdf/read.ts';
import { carryOut } from '../../src/documents/work.ts';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { readFile, refuses, tagOf } from './support/books.ts';
import { keepToLookAt } from './support/made.ts';

/** A form of an office: a line, some lines, a box, a choice and a list. */
async function form(change: (pdf: PDFDocument) => void = () => undefined): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  page.drawText('Application for a garden plot', { x: 50, y: 780, size: 16 });
  const f = pdf.getForm();
  const at = (y: number): { x: number; y: number; width: number; height: number } => ({
    x: 200,
    y,
    width: 250,
    height: 20,
  });
  f.createTextField('name').addToPage(page, at(720));
  const remarks = f.createTextField('remarks');
  remarks.enableMultiline();
  remarks.addToPage(page, { ...at(600), height: 90 });
  f.createCheckBox('member').addToPage(page, { ...at(570), width: 20 });
  const size = f.createDropdown('size');
  size.addOptions(['small', 'large']);
  size.addToPage(page, at(530));
  const town = f.createTextField('town');
  town.setText('Graz');
  town.addToPage(page, at(490));
  // The fields are drawn first: the library would take out again what is put in later.
  f.updateFieldAppearances();
  change(pdf);
  return Buffer.from(await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }));
}
/** The change by one step and its check by the other one, as two processes do it. */
async function filled(old: Buffer, fields: FieldValues): Promise<Buffer> {
  const change = { op: 'fill', fields } as const;
  const given = { name: 'a.pdf', tag: tagOf(old) };
  const { made, stated } = await carryOut(
    { files: { input: given }, work: { is: 'write', change } },
    () => old,
  );
  assert.ok(made !== undefined && stated !== undefined);
  await carryOut({ files: { input: given, next: given }, work: { is: 'check', change }, stated }, (name) =>
    name === 'next' ? made : old,
  );
  return made;
}

describe('pdf.fill', () => {
  it('fields are filled behind the old file, whose bytes all stay, and read back', async () => {
    const old = await form();
    const next = await filled(old, {
      name: 'Ana Moreau',
      remarks: 'near the water\nif there is one',
      member: true,
      size: 'large',
    });
    keepToLookAt('form.pdf', next);
    assert.ok(next.subarray(0, old.length).equals(old));
    assert.deepEqual(Object.fromEntries(await valuesIn(next)), {
      ...{
        name: 'Ana Moreau',
        remarks: 'near the water\nif there is one',
        member: 'yes',
        size: 'large',
        town: 'Graz',
      },
    });
    const { fields } = await fillPdf(next, { town: 'Linz' });
    assert.deepEqual(fields, [{ name: 'town', before: 'Graz', after: 'Linz' }]);
  });
  it('letters beyond those of the western world stand in the field', async () => {
    const next = await filled(await form(), { name: 'Zoë Łukasz Κώστας' });
    keepToLookAt('form-letters.pdf', next);
    assert.equal((await valuesIn(next)).get('name'), 'Zoë Łukasz Κώστας');
  });
  it('a text that is longer than its field is told of', async () => {
    const { notes } = await fillPdf(await form(), { remarks: 'word '.repeat(600), name: 'Ana' });
    assert.equal(notes.length, 1);
    assert.match(notes[0] ?? '', /"remarks" is longer/);
  });
  it('a field that is not there, a value that it does not take and a form without fields are refused', async () => {
    const old = await form();
    await refuses(fillPdf(old, { nme: 'x' }), /"name", "remarks"/, 'not_found');
    await refuses(fillPdf(old, { size: 'huge' }), /"small", "large"/);
    await refuses(fillPdf(old, { member: 'yes' }), /true or false/);
    await refuses(fillPdf(makePdf([[[50, 700, 'no form']]]), { a: 'b' }), /no form/, 'unsupported');
  });
  it('a form of the old kind (XFA) is refused', async () => {
    const old = await form((pdf) => pdf.getForm().acroForm.dict.set(PDFName.of('XFA'), pdf.context.obj([])));
    await refuses(fillPdf(old, { name: 'x' }), /XFA/, 'unsupported');
  });
});

describe('pdf.signed', () => {
  it('a signed file is never written', async () => {
    const old = await form((pdf) => {
      const signature = pdf.context.obj({
        FT: 'Sig',
        V: { Type: 'Sig', ByteRange: [0, 1, 2, 3] },
      });
      pdf.getForm().acroForm.addField(pdf.context.register(signature));
      pdf.getForm().acroForm.dict.set(PDFName.of('SigFlags'), pdf.context.obj(3));
    });
    await refuses(fillPdf(old, { name: 'x' }), /signed|signature/i, 'needs_app');
  });
});

describe('pdf.pages', () => {
  it('pages of one file, in the order asked, and those of a second one behind them', async () => {
    const a = makePdf([[[50, 700, 'one']], [[50, 700, 'two']], [[50, 700, 'three']]]);
    const b = makePdf([[[50, 700, 'last']]]);
    const { bytes } = await pagesOf(a, { keep: '3, 1', add: '1' }, b);
    const read = JSON.stringify(await readFile(bytes, { part: 'text' }));
    assert.match(read, /three[^]*one[^]*last/);
    assert.doesNotMatch(read, /two/);
    await refuses(pagesOf(a, { keep: '2-9' }), /has 3/, 'not_found');
  });
});
