import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { type FieldValues, fillPdf, pagesOf } from '../../src/documents/pdf/change.ts';
import { valuesIn } from '../../src/documents/pdf/read.ts';
import { carryOut } from '../../src/documents/work.ts';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { readFile, refuses, tagOf } from './support/books.ts';
import { madeForm, keepToLookAt } from './support/made.ts';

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
    const old = await madeForm();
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
  it('a choice of one and a list are set, and all else of them stays', async () => {
    const old = await madeForm((pdf) => {
      const [page, form] = [pdf.getPage(0), pdf.getForm()];
      const [way, days] = [form.createRadioGroup('way'), form.createOptionList('days')];
      way.addOptionToPage('by post', page, { x: 50, y: 400, width: 14, height: 14 });
      way.addOptionToPage('by hand', page, { x: 90, y: 400, width: 14, height: 14 });
      way.select('by hand');
      days.setOptions(['Monday', 'Friday']);
      days.addToPage(page, { x: 200, y: 380, width: 100, height: 40 });
      form.updateFieldAppearances();
    });
    const now = await valuesIn(await filled(old, { way: 'by post', days: 'Friday' }));
    assert.deepEqual([now.get('days'), now.get('town')], ['Friday', 'Graz']);
    await refuses(fillPdf(old, { way: 'by air' }), /"by post", "by hand"/);
  });
  it('letters beyond those of the western world stand in the field', async () => {
    const next = await filled(await madeForm(), { name: 'Zoë Łukasz Κώστας' });
    keepToLookAt('form-letters.pdf', next);
    assert.equal((await valuesIn(next)).get('name'), 'Zoë Łukasz Κώστας');
  });
  it('a text that is longer than its field is told of', async () => {
    const { notes } = await fillPdf(await madeForm(), { remarks: 'word '.repeat(600), name: 'Ana' });
    assert.equal(notes.length, 1);
    assert.match(notes[0] ?? '', /"remarks" is longer/);
  });
  it('a field that is not there, a value that it does not take and a form without fields are refused', async () => {
    const old = await madeForm();
    await refuses(fillPdf(old, { nme: 'x' }), /"name", "remarks"/, 'not_found');
    await refuses(fillPdf(old, { size: 'huge' }), /"small", "large"/);
    await refuses(fillPdf(old, { member: 'yes' }), /true or false/);
    await refuses(fillPdf(makePdf([[[50, 700, 'no form']]]), { a: 'b' }), /no form/, 'unsupported');
  });
  it('a form of the old kind (XFA) without any other description is refused', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.getForm().acroForm.dict.set(PDFName.of('XFA'), pdf.context.obj([]));
    const old = Buffer.from(await pdf.save({ updateFieldAppearances: false }));
    await refuses(fillPdf(old, { name: 'x' }), /XFA/, 'unsupported');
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
