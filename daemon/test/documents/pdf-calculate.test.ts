import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDocument, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from '@cantoo/pdf-lib';
import { totalsIn } from '../../src/documents/pdf/check-totals.ts';
import { checkFilled } from '../../src/documents/pdf/compare.ts';
import { library, loaded } from '../../src/documents/pdf/library.ts';
import { valuesIn } from '../../src/documents/pdf/read.ts';
import { readFile, refuses } from './support/books.ts';
import { calculation, filled, notesOf, scriptIn, withFields } from './support/calculated.ts';
import { keepToLookAt, madeForm } from './support/made.ts';
import { signedForm, signer } from './support/signed.ts';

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
    { name: 'line', beside: 'left: line', before: '$21.00', after: '$5,250.00' },
    { name: 'total', beside: 'left: total', before: '$22.00', after: '$5,251.00' },
  ]);
  assert.match(notesOf(answer), /Worked out again: "line", the product of 2 fields/);
  assert.match(notesOf(answer), /Worked out again: "total", the sum of 3 fields/);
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
  assert.match(notesOf(answer), /Not worked out again: "tax"\. A script of the form does that/);
  assert.match(notesOf(answer), /Not worked out again: "all"\. It hangs on "tax"\./);
  assert.match(
    notesOf(answer),
    /Not worked out again: "gone"\. The form names a field for it that is not there\./,
  );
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
    assert.match(notesOf(answer), isRead ? /^Worked out again/ : /^Not worked out again: "sum"/, b);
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
  assert.match(notesOf(idle.answer), /Not worked out again: "sum"/);
  const { next, answer } = await filled(await madeForm(withFields(sum)), { a: '2', sum: '3' });
  assert.equal((await valuesIn(next)).get('sum'), '3');
  assert.match(notesOf(answer), /The form works out "sum" itself/);
});

test('pdf.calculate: a total that the writer forgot, or made up, is caught by the check', async () => {
  const old = await madeForm(withFields(ORDER));
  const asked = { count: '3' };
  const { next } = await filled(old, asked);
  const all = await checkFilled(old, next, asked, []);
  assert.deepEqual(all, { count: '3', line: '31.5', total: '32.5' });
  const { next: other } = await filled(old, { count: '3', apart: '8' });
  await refuses(checkFilled(old, other, asked), /something else has changed/, 'tool_failed');
});

test('pdf.calculate: with the signature of a publisher in place it holds after the totals are written', async (t) => {
  const old = await signedForm(signer(t), { as: 'certified', more: withFields(ORDER) });
  const { next, answer } = await filled(old, { count: '4' });
  assert.ok(next.subarray(0, old.length).equals(old));
  assert.equal((await valuesIn(next)).get('total'), '43');
  assert.match(notesOf(answer), /still in it, and it holds/);
});

const GERMAN = (places = 2): string => `AFNumber_Format(${places}, 2, 0, 0, "", true);`;
test('pdf.calculate: a subtotal of 15,375 in a German form is fifteen and not fifteen thousand', async () => {
  const f = GERMAN();
  const fields = {
    ...{ hours: { value: '1', f }, rate: { value: '1,23', f }, extra: { value: '10', f } },
    line: { value: '1.23', c: calculation('PRD', ['hours', 'rate']), f },
    total: { value: '11.23', c: calculation('SUM', ['line', 'extra']), f },
  };
  // 12,5 x 1,23 = 15,375 and 15,375 + 10 = 25,375.
  const { next, answer } = await filled(await madeForm(withFields(fields)), { hours: '12,5' });
  keepToLookAt('form-german.pdf', next);
  const now = await valuesIn(next);
  assert.deepEqual([now.get('line'), now.get('total')], ['15.375', '25.375']);
  assert.deepEqual(
    (answer['fields'] as { before: string; after: string }[]).map((x) => [x.before, x.after]),
    [
      ['1', '12,5'],
      ['1,23', '15,38'],
      ['11,23', '25,38'],
    ],
  );
  const { text = '' } = await readFile(next, { part: 'form' });
  assert.match(text, /15\.375, shown as 15,38/);
  assert.match(text, /25\.375, shown as 25,38/);
  // The same subtotal stands in the file already, as a program for forms has left it.
  const later = await filled(next, { extra: '20' });
  assert.equal((await valuesIn(later.next)).get('total'), '35.375');
  // Whoever gives it a value in place of the form can mean both, so nothing is built on it.
  const given = await filled(next, { line: '15.375' });
  assert.match(notesOf(given.answer), /Not worked out again: "total"\. What stands in "line" cannot be read/);
});

test('pdf.calculate: the check reads the number that is shown, and does not take the word of who wrote it', async () => {
  const f = GERMAN();
  const old = await madeForm(
    withFields({ a: { value: '1', f }, sum: { value: '1', c: calculation('SUM', ['a']), f } }),
  );
  const { next } = await filled(old, { a: '15,375' });
  const wrong = async (held: string, shown: string): Promise<Buffer> => {
    const pdf = await PDFDocument.load(next, { updateMetadata: false });
    const field = pdf.getForm().getTextField('sum');
    field.setText(shown);
    pdf.getForm().updateFieldAppearances();
    field.acroField.setValue(PDFString.of(held));
    return Buffer.from(await pdf.save({ updateFieldAppearances: false }));
  };
  const l = await library();
  const [was, asked] = [await loaded(l, old, false), { a: '15,375' }];
  assert.deepEqual(totalsIn(l, was, await loaded(l, next, false), asked, []), { sum: '15.375' });
  for (const [held, shown, says] of [
    ...[['15.375', '15.375,00', /shows "15\.375,00" for 15\.375/] as const],
    ...[['15375', '15.375,00', /is not what the form works out/] as const],
    ...[['1', '1,00', /is not what the form works out/] as const],
  ]) {
    const made = await wrong(held, shown);
    const pdf = await loaded(l, made, false);
    assert.throws(() => totalsIn(l, was, pdf, asked, []), says);
  }
});

test('pdf.calculate: scripts that may set another field are told of, whenever they run', async () => {
  const set = 'this.getField("total").value = 5;';
  const base = { a: { value: '1' }, total: { value: '1' } };
  const says = /The form has scripts that may set other fields\. None was run, so look at its totals\./;
  const cases: [string, Buffer, boolean][] = [];
  for (const on of ['V', 'Bl', 'K', 'Fo'])
    cases.push([on, await madeForm(withFields({ ...base, a: { value: '1', on: { [on]: set } } })), true]);
  cases.push(
    ['format', await madeForm(withFields({ ...base, a: { value: '1', f: set } })), true],
    ['hidden', await madeForm(withFields({ ...base, h: { value: '', c: set, isHidden: true } })), true],
    [
      'document',
      await madeForm((pdf) => {
        withFields(base)(pdf);
        const names = { Names: [PDFString.of('all'), scriptIn(pdf, 'function sum() {}')] };
        pdf.catalog.set(PDFName.of('Names'), pdf.context.obj({ JavaScript: { Kids: [names] } }));
      }),
      true,
    ],
    [
      'standard',
      await madeForm(
        withFields({
          ...base,
          a: {
            ...{ value: '1', f: MONEY },
            on: {
              K: 'AFNumber_Keystroke(2, 0, 0, 0, "$", true);',
              V: 'AFRange_Validate(true, 0, true, 99);',
            },
          },
        }),
      ),
      false,
    ],
    ['another field', await madeForm(withFields({ ...base, b: { value: '1', on: { V: set } } })), false],
  );
  for (const [name, old, isTold] of cases) {
    const { answer } = await filled(old, { a: '2' });
    assert.equal(says.test(notesOf(answer)), isTold, name);
  }
});

test('pdf.calculate: two currencies are never put together, wherever they stand', async () => {
  const sum = calculation('SUM', ['a', 'b']);
  const euro = 'AFNumber_Format(2, 2, 0, 0, "\\u20ac ", true);';
  for (const fields of [
    { a: { value: '15 \u20ac' }, b: { value: '20 $' }, sum: { value: '9', c: sum } },
    { a: { value: '15', f: euro }, b: { value: '20', f: MONEY }, sum: { value: '9', c: sum } },
    { a: { value: '15' }, b: { value: '20 $' }, sum: { value: '9', c: sum, f: euro } },
  ]) {
    const { next, answer } = await filled(await madeForm(withFields(fields)), {
      a: fields.a.value.replace('5', '6'),
    });
    assert.match(notesOf(answer), /Not worked out again: "sum"\. It would put .+ and .+ together\./);
    assert.equal((await valuesIn(next)).get('sum'), '9');
  }
  const same = {
    a: { value: '15 \u20ac' },
    b: { value: '20', f: euro },
    sum: { value: '9', c: sum, f: euro },
  };
  const { answer } = await filled(await madeForm(withFields(same)), { a: '1.016,5 EUR' });
  assert.equal((answer['fields'] as { after: string }[])[1]?.after, '\u20ac 1.036,50');
});

test('pdf.calculate: a total is called old only where it hangs on the change, or nobody can tell', async () => {
  const own = (body: string) => ({ value: '7', c: body });
  const old = await madeForm(
    withFields({
      ...{ who: {}, a: { value: '1' }, b: { value: 'n/a' } },
      sum: { value: '3', c: calculation('SUM', ['a', 'b']) },
      half: own('var x = this.getField("a").value; if (x > 2) event.value = x / 2; else event.value = 0;'),
      after: { value: '7', c: calculation('SUM', ['half']) },
    }),
  );
  assert.deepEqual((await filled(old, { who: 'Ana' })).answer['notes'], []);
  const all = notesOf((await filled(old, { a: '4' })).answer);
  assert.match(
    all,
    /Not worked out again: "sum"\. What stands in "b" cannot be read as one number for sure\./,
  );
  assert.match(all, /Not worked out again: "half"\. A script of the form does that/);
  assert.match(all, /Not worked out again: "after"\. It hangs on "half"\./);
  assert.doesNotMatch(all, /may set other fields/);
  // Where the script does not say plainly which fields it reads, it may be any.
  for (const body of [
    'event.value = this.getField("a" + n).value;',
    'event.value = all();',
    'event.value = this["getField"]("who").value;',
    'event.value = "x".replace(/"/, "") + this.getField("who").value + "/";',
  ]) {
    const unclear = await madeForm(withFields({ who: {}, a: { value: '1' }, c: own(body) }));
    assert.match(notesOf((await filled(unclear, { who: 'Ana' })).answer), /Not worked out again: "c"/, body);
  }
});

test('pdf.calculate: a look that nobody here can read, and a field without room, keep their old value', async () => {
  const c = calculation('SUM', ['a']);
  const old = await madeForm(
    withFields({
      ...{ a: { value: '1' }, shown: { value: '1', c, f: 'event.value = "about " + event.value;' } },
      ...{
        small: { value: '1', c, f: GERMAN(), most: 6 },
        pct: { value: '1', f: 'AFPercent_Format(0, 2);' },
      },
      part: { value: '1', c: calculation('PRD', ['a', 'pct']) },
    }),
  );
  const { next, answer } = await filled(old, { a: '1234', pct: '19' });
  assert.match(notesOf(answer), /Not worked out again: "shown"\. A script of the form says how it is shown/);
  assert.match(notesOf(answer), /Not worked out again: "small"\. The new value has no room in it/);
  assert.match(notesOf(answer), /Not worked out again: "part"\. What stands in "pct" cannot be read/);
  const now = await valuesIn(next);
  assert.deepEqual(
    ['shown', 'small', 'part'].map((n) => now.get(n)),
    ['1', '1', '1'],
  );
});
