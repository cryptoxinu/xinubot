import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PDFDocument,
  PDFHexString,
  PDFName,
  type PDFObject,
  PDFRawStream,
  decodePDFRawStream,
} from '@cantoo/pdf-lib';
import type { JsonObject } from '@xinu/proto';
import type { FieldValues } from '../../src/documents/pdf/change.ts';
import { checkFilled } from '../../src/documents/pdf/compare.ts';
import { valuesIn } from '../../src/documents/pdf/read.ts';
import { carryOut } from '../../src/documents/work.ts';
import { refuses, tagOf } from './support/books.ts';
import { keepToLookAt, madeForm } from './support/made.ts';
import { signedForm, signer } from './support/signed.ts';

interface Made {
  value?: string;
  /** The script that works it out, and the one that shows it. */
  c?: string;
  f?: string;
  most?: number;
}
/** A form of invented fields with scripts, in the order in which they are given. `order`: those that it works out. */
const withFields =
  (all: Record<string, Made>, order?: readonly string[]) =>
  (pdf: PDFDocument): void => {
    const form = pdf.getForm();
    const page = pdf.getPage(0);
    Object.entries(all).forEach(([name, { value = '', c, f, most }], i) => {
      const field = form.createTextField(name);
      if (most !== undefined) field.setMaxLength(most);
      field.setText(value);
      field.addToPage(page, { x: 200, y: 440 - i * 26, width: 120, height: 20 });
      page.drawText(name, { x: 50, y: 446 - i * 26, size: 11 });
      const script = (js: string): PDFObject =>
        pdf.context.obj({ S: 'JavaScript', JS: PDFHexString.fromText(js) });
      if (c !== undefined || f !== undefined)
        field.acroField.dict.set(
          PDFName.of('AA'),
          pdf.context.obj({
            ...(c === undefined ? {} : { C: script(c) }),
            ...(f === undefined ? {} : { F: script(f) }),
          }),
        );
    });
    form.updateFieldAppearances();
    const calculated = order ?? Object.keys(all).filter((n) => all[n]?.c !== undefined);
    form.acroForm.dict.set(PDFName.of('CO'), pdf.context.obj(calculated.map((n) => form.getField(n).ref)));
  };
const calculation = (way: string, names: readonly string[]): string =>
  `AFSimple_Calculate("${way}", new Array (${names.map((n) => JSON.stringify(n)).join(', ')}));`;

async function filled(old: Buffer, fields: FieldValues): Promise<{ next: Buffer; answer: JsonObject }> {
  const change = { op: 'fill', fields } as const;
  const given = { name: 'a.pdf', tag: tagOf(old) };
  const { made, stated, answer } = await carryOut(
    { files: { input: given }, work: { is: 'write', change } },
    () => old,
  );
  assert.ok(made !== undefined && stated !== undefined);
  await carryOut({ files: { input: given, next: given }, work: { is: 'check', change }, stated }, (name) =>
    name === 'next' ? made : old,
  );
  return { next: made, answer };
}
const notes = (answer: JsonObject): string => (answer['notes'] as string[]).join('\n');
const MONEY = 'AFNumber_Format(2, 0, 0, 0, "$", true);';
const ORDER = {
  price: { value: '10.50', f: MONEY },
  count: { value: '2' },
  'extra.a': { value: '1' },
  'extra.b': { value: '' },
  line: { value: '21', c: calculation('PRD', ['price', 'count']), f: MONEY },
  total: { value: '22', c: calculation('SUM', ['line', 'extra']), f: MONEY },
  apart: { value: '9', c: calculation('SUM', ['extra.a']) },
};

test('pdf.calculate: products and sums are worked out again in the order of the form, and nothing else', async () => {
  const old = await madeForm(withFields(ORDER));
  const { next, answer } = await filled(old, { count: '500' });
  keepToLookAt('form-worked-out.pdf', next);
  const now = await valuesIn(next);
  assert.deepEqual([now.get('line'), now.get('total'), now.get('apart')], ['5250', '5251', '9']);
  assert.deepEqual(answer['fields'], [
    { name: 'count', beside: 'left: count', before: '2', after: '500' },
    { name: 'line', beside: 'left: line', before: '21', after: '5250' },
    { name: 'total', beside: 'left: total', before: '22', after: '5251' },
  ]);
  assert.match(notes(answer), /Worked out again: "line", the product of 2 fields/);
  assert.match(notes(answer), /Worked out again: "total", the sum of 3 fields/);
  // Shown as the form shows it, and held as the number alone.
  const pdf = await PDFDocument.load(next, { updateMetadata: false });
  const [widget] = pdf.getForm().getTextField('total').acroField.getWidgets();
  const look = pdf.context.lookup(widget?.getAppearances()?.normal);
  assert.ok(look instanceof PDFRawStream);
  const drawn = Buffer.from(decodePDFRawStream(look).decode()).toString('latin1');
  assert.ok(drawn.includes(Buffer.from('$5,251.00').toString('hex').toUpperCase()), drawn);
});

test('pdf.calculate: least, greatest and average, in the ways in which the script may be written', async () => {
  const names = ['a', 'b', 'c'];
  const old = await madeForm(
    withFields({
      ...{ a: { value: '1' }, b: { value: '2' }, c: { value: '4' } },
      least: { c: calculation('MIN', names) },
      most: { c: "AFSimple_Calculate('MAX', ['a', 'b', 'c'])" },
      mean: { c: 'AFSimple_Calculate("AVG", "a, b, c")' },
    }),
  );
  const now = await valuesIn((await filled(old, { a: '-3.5' })).next);
  assert.deepEqual([now.get('least'), now.get('most'), now.get('mean')], ['-3.5', '4', '0.833333']);
});

test('pdf.calculate: a script of another kind is not run, and its field and what hangs on it are named', async () => {
  const old = await madeForm(
    withFields({
      ...{ a: { value: '1' }, b: { value: '2' } },
      tax: { value: '7', c: 'event.value = this.getField("a").value * 0.19; app.alert("x");' },
      sum: { value: '3', c: calculation('SUM', ['a', 'b']) },
      all: { value: '10', c: calculation('SUM', ['sum', 'tax']) },
      gone: { value: '1', c: calculation('SUM', ['a', 'nowhere']) },
      idle: { value: '5', c: calculation('SUM', ['b']) },
    }),
  );
  const { next, answer } = await filled(old, { a: '5' });
  const now = await valuesIn(next);
  assert.deepEqual(
    ['tax', 'sum', 'all', 'gone', 'idle'].map((n) => now.get(n)),
    ['7', '7', '10', '1', '5'],
  );
  assert.match(notes(answer), /Not worked out again: "tax", "all", "gone"\./);
});

test('pdf.calculate: a text, a mark that can mean two numbers and a share stay unread', async () => {
  const sum = calculation('SUM', ['a', 'b']);
  for (const [b, isRead] of [
    ...[['n/a', false] as const, ['1,234', false] as const, ['5%', false] as const],
    ...[['1,234.50', true] as const, ['', true] as const, ['$5.00', true] as const],
  ]) {
    const old = await madeForm(
      withFields({ a: { value: '1' }, b: { value: b }, sum: { value: '8', c: sum } }),
    );
    const { answer } = await filled(old, { a: '2' });
    assert.match(notes(answer), isRead ? /^Worked out again/ : /^Not worked out again: "sum"/, b);
  }
  const comma = 'AFNumber_Format(2, 2, 0, 0, " \u20ac", false);';
  const old = await madeForm(
    withFields({ a: { value: '1' }, b: { value: '1.234', f: comma }, sum: { value: '8', c: sum, f: comma } }),
  );
  assert.equal((await valuesIn((await filled(old, { a: '2' })).next)).get('sum'), '1236');
});

test('pdf.calculate: a script that the form never calls, and a total that somebody gives', async () => {
  const sum = { a: { value: '1' }, sum: { value: '1', c: calculation('SUM', ['a']) } };
  const idle = await filled(await madeForm(withFields(sum, [])), { a: '2' });
  assert.match(notes(idle.answer), /Not worked out again: "sum"/);
  const { next, answer } = await filled(await madeForm(withFields(sum)), { a: '2', sum: '3' });
  assert.equal((await valuesIn(next)).get('sum'), '3');
  assert.match(notes(answer), /The form works out "sum" itself/);
});

test('pdf.calculate: a total that the writer forgot, or made up, is caught by the check', async () => {
  const old = await madeForm(withFields(ORDER));
  const asked = { count: '3' };
  const { next } = await filled(old, asked);
  const all = await checkFilled(old, next, asked);
  assert.deepEqual(all, { count: '3', line: '31.5', total: '32.5' });
  const { next: other } = await filled(old, { count: '3', apart: '8' });
  await refuses(checkFilled(old, other, asked), /something else has changed/, 'tool_failed');
});

test('pdf.calculate: with the signature of a publisher in place it holds after the totals are written', async (t) => {
  const old = await signedForm(signer(t), { as: 'certified', more: withFields(ORDER) });
  const { next, answer } = await filled(old, { count: '4' });
  assert.ok(next.subarray(0, old.length).equals(old));
  assert.equal((await valuesIn(next)).get('total'), '43');
  assert.match(notes(answer), /still in it, and it holds/);
});
