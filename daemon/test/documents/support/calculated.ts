import assert from 'node:assert/strict';
import { type PDFDocument, PDFHexString, PDFName, type PDFObject } from '@cantoo/pdf-lib';
import type { JsonObject } from '@xinu/proto';
import type { FieldValues } from '../../../src/documents/pdf/change.ts';
import { carryOut } from '../../../src/documents/work.ts';
import { TODAY, tagOf } from './books.ts';

export interface Made {
  /** What it holds, and what its picture shows where that is another text. */
  value?: string;
  shown?: string;
  /** The script that works it out, and the one that shows it. */
  c?: string;
  f?: string;
  /** Scripts for other occasions, such as `V` when it is checked. */
  on?: Record<string, string>;
  most?: number;
  isHidden?: boolean;
}
export const scriptIn = (pdf: PDFDocument, js: string): PDFObject =>
  pdf.context.obj({ S: 'JavaScript', JS: PDFHexString.fromText(js) });
/** A form of invented fields with scripts, in the order in which they are given. `order`: those that it works out. */
export const withFields =
  (all: Record<string, Made>, order?: readonly string[]) =>
  (pdf: PDFDocument): void => {
    const form = pdf.getForm();
    Object.entries(all).forEach(([name, { value = '', shown, c, f, on = {}, most, isHidden }], i) => {
      if (i > 0 && i % 16 === 0) pdf.addPage([595, 842]);
      const page = pdf.getPage(pdf.getPageCount() - 1);
      const field = form.createTextField(name);
      if (most !== undefined) field.setMaxLength(most);
      field.setText(shown ?? value);
      const y = 440 - (i % 16) * 26;
      field.addToPage(page, { x: 200, y, width: 120, height: 20, hidden: isHidden === true });
      page.drawText(name, { x: 50, y: y + 6, size: 11 });
      const scripts = { ...(c === undefined ? {} : { C: c }), ...(f === undefined ? {} : { F: f }), ...on };
      if (Object.keys(scripts).length > 0)
        field.acroField.dict.set(
          PDFName.of('AA'),
          pdf.context.obj(
            Object.fromEntries(Object.entries(scripts).map(([k, js]) => [k, scriptIn(pdf, js)])),
          ),
        );
    });
    form.updateFieldAppearances();
    for (const [name, { value = '', shown }] of Object.entries(all))
      if (shown !== undefined) form.getTextField(name).acroField.setValue(PDFHexString.fromText(value));
    const calculated = order ?? Object.keys(all).filter((n) => all[n]?.c !== undefined);
    form.acroForm.dict.set(PDFName.of('CO'), pdf.context.obj(calculated.map((n) => form.getField(n).ref)));
  };
export const calculation = (way: string, names: readonly string[]): string =>
  `AFSimple_Calculate("${way}", new Array (${names.map((n) => JSON.stringify(n)).join(', ')}));`;

/** Filled by one step and checked by the other one, as two processes do it. */
export async function filled(
  old: Buffer,
  fields: FieldValues,
): Promise<{ next: Buffer; answer: JsonObject }> {
  const change = { op: 'fill', fields } as const;
  const given = { name: 'a.pdf', tag: tagOf(old) };
  const { made, stated, answer } = await carryOut(
    { files: { input: given }, today: TODAY, work: { is: 'write', change } },
    () => old,
  );
  assert.ok(made !== undefined && stated !== undefined);
  await carryOut(
    { files: { input: given, next: given }, today: TODAY, work: { is: 'check', change }, stated },
    (name) => (name === 'next' ? made : old),
  );
  return { next: made, answer };
}
export const notesOf = (answer: JsonObject): string => (answer['notes'] as string[]).join('\n');
