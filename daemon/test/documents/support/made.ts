import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from '@cantoo/pdf-lib';
import { makeBook, makeCsv } from '../../../src/documents/make/book.ts';
import { checkMade } from '../../../src/documents/make/check.ts';
import { makeDeck } from '../../../src/documents/make/deck.ts';
import { makePdf } from '../../../src/documents/make/pdf.ts';
import type { NewFile } from '../../../src/documents/make/spec.ts';
import { makeWord } from '../../../src/documents/make/word.ts';
import { open } from '../../../src/documents/parse.ts';
import { TODAY } from './books.ts';

/** A new file of a kind, read back by the check that stands between it and the disk. */
export async function madeFile(file: NewFile, isUntrusted = false): Promise<Buffer> {
  const bytes = await (async (): Promise<Buffer> => {
    switch (file.kind) {
      case 'xlsx':
        return makeBook(file.sheets, { formulasAsText: isUntrusted }).bytes;
      case 'csv':
        return makeCsv(file.sheets, { isUntrusted }).bytes;
      case 'docx':
        return makeWord(file.markdown);
      case 'pptx':
        return makeDeck(file.slides);
      case 'pdf':
        return makePdf(file.markdown);
    }
  })();
  await checkMade(bytes, file, await open(bytes, `new.${file.kind}`, { today: TODAY }));
  return bytes;
}

/** Keeps a new file for somebody to look at, where `XINU_LOOK` names a folder. */
export function keepToLookAt(name: string, bytes: Buffer): void {
  const folder = process.env['XINU_LOOK'];
  if (folder === undefined) return;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), bytes);
}

/** A form of an office: a line, some lines, a box, a choice and a list. */
export async function madeForm(change: (pdf: PDFDocument) => void = () => undefined): Promise<Buffer> {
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

/** Such forms have a field and its place on the page in one, and no value where nobody wrote one. */
export function inOne(pdf: PDFDocument, name: string): PDFDict {
  const over = pdf.getPage(0).node.Annots() ?? assert.fail('it has fields');
  const { dict, ref } = pdf.getForm().getField(name).acroField;
  const [kid] = dict.lookup(PDFName.of('Kids'), PDFArray).asArray();
  for (const [key, x] of pdf.context.lookup(kid, PDFDict).entries())
    if (key !== PDFName.of('Parent')) dict.set(key, x);
  over.set(over.indexOf(kid ?? assert.fail(name)) ?? assert.fail(name), ref);
  for (const key of ['Kids', 'V']) dict.delete(PDFName.of(key));
  return dict;
}
/** Describes the form a second time, in the older way. */
export function addOlder(pdf: PDFDocument, data: string): void {
  const all = `<xfa:datasets xmlns:xfa="x"><xfa:data>${data}</xfa:data></xfa:datasets>`;
  const older = [PDFString.of('datasets'), pdf.context.register(pdf.context.flateStream(all))];
  pdf.getForm().acroForm.dict.set(PDFName.of('XFA'), pdf.context.obj(older));
}
