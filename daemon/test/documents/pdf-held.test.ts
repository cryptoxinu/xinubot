import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } from '@cantoo/pdf-lib';
import { type Told, numbersIn, totalsIn } from '../../src/documents/pdf/check-totals.ts';
import { library, loaded } from '../../src/documents/pdf/library.ts';
import { format } from '../../src/documents/decimal.ts';
import { signsFile } from '../../src/documents/make/fonts.ts';
import { givenTo, seenFor } from '../../src/documents/pdf/held.ts';
import { picturesIn, valuesIn } from '../../src/documents/pdf/read.ts';
import { lookOf } from '../../src/documents/pdf/scripts.ts';
import { readFile, refuses } from './support/books.ts';
import { type Made, calculation, filled, notesOf, scriptIn, withFields } from './support/calculated.ts';
import { madeForm } from './support/made.ts';
import { typedInViewer } from './support/viewer.ts';

/** Number looks as the menus of a program for forms write them: `AFNumber_Format` with this style and currency. */
const look = (style: number, places = 2, currency = '', less = 0): string =>
  `AFNumber_Format(${places}, ${style}, ${less}, 0, ${JSON.stringify(currency)}, false);`;
const typing = (style: number, places = 2): string =>
  `AFNumber_Keystroke(${places}, ${style}, 0, 0, "", false);`;
const GERMAN = 'AFNumber_Format(2, 2, 0, 0, " \\u20ac", false);';
const isNamed = (notes: string, name: string): boolean =>
  notes
    .split('\n')
    .some((n) => n.startsWith('Not worked') && n.split('. ')[0]?.includes(`"${name}"`) === true);
const isTold = (notes: string, name: string): boolean =>
  notes.split('\n').some((n) => n.startsWith('A program for PDF counts') && n.includes(`"${name}"`));

/**
 * What the scripts of a viewer count a text as, by the look of its field, and what we do then: `same` number, or one that
 * is read as people read it and of which it is `told` that a program counts it otherwise, or a total that is `named`.
 * The numbers were taken down from pdf.js, and it is asked again here, so none of them is a belief of ours.
 */
const READS: [look: string, holds: string, counts: number, we: 'same' | 'told' | 'named'][] = [
  ...(
    [
      ['1.125', 1.125, 'same'],
      ['12.345', 12.345, 'same'],
      ['-1.5', -1.5, 'same'],
      ['1234567.891', 1234567.891, 'same'],
      ['1,125', 1.125, 'told'],
      ['1.234,50', 1.234, 'told'],
      ['1,234.50', 1.234, 'told'],
      ['(1,234.50)', 0, 'told'],
      ['n/a', 0, 'named'],
      ['', 0, 'same'],
    ] as const
  ).flatMap(([holds, counts, we]): (typeof READS)[number][] => [
    [look(0), holds, counts, we],
    [look(4), holds, counts, we],
    [look(2), holds, counts, holds === '1,125' ? 'same' : we],
    [look(3), holds, counts, holds === '1,125' ? 'same' : we],
  ]),
  // Without a look, a mark that can part a group of three may mean two numbers.
  ['', '1.125', 1.125, 'named'],
  ['', '1234.5', 1234.5, 'same'],
  ['', '7,7', 7.7, 'same'],
  ['', "1'234.50", 1, 'told'],
  ['', '1 234,50', 1, 'told'],
  ['', '19%', 19, 'named'],
  ['AFPercent_Format(1, 2);', '0.19', 0.19, 'same'],
  ['AFPercent_Format(1, 2);', '19', 19, 'named'],
  ['AFPercent_Format(1, 2);', '19%', 19, 'told'],
  ['AFPercent_Format(1, 2);', '7,7', 7.7, 'named'],
];
test('pdf.viewer_reads: no number is counted otherwise than a viewer counts it without a word about it', async () => {
  const all: Record<string, Made> = { y: { value: '0' } };
  for (const [i, [f, value]] of READS.entries())
    all[`x${i}`] = { value, shown: '', ...(f === '' ? {} : { f }) };
  for (const i of READS.keys()) all[`s${i}`] = { c: calculation('SUM', [`x${i}`, 'y']) };
  const old = await madeForm(withFields(all));
  const viewed = await typedInViewer(old, { y: '1' });
  const { next, answer } = await filled(old, { y: '1' });
  const [now, notes] = [await valuesIn(next), notesOf(answer)];
  for (const [i, [f, holds, counts, we]] of READS.entries()) {
    const which = `"${holds}" with ${f}`;
    const viewers = Number(viewed.get(`s${i}`)?.held);
    assert.equal(Math.round((viewers - 1) * 1e6) / 1e6, counts, `the viewer: ${which}`);
    const ours = isNamed(notes, `s${i}`) ? 'named' : isTold(notes, `x${i}`) ? 'told' : 'same';
    assert.equal(ours, we, which);
    assert.equal(Number(now.get(`s${i}`)) === viewers, ours === 'same', which);
  }
});

const POWER = {
  price: { value: '1.125', shown: '1,125 \u20ac', f: look(2, 3, ' \u20ac'), on: { K: typing(2, 3) } },
  count: { value: '100', shown: '100', f: look(2, 0), on: { K: typing(2, 0) } },
  base: { value: '10', shown: '10,00 \u20ac', f: GERMAN, on: { K: typing(2) } },
  cost: { value: '112.5', shown: '112,50 \u20ac', f: GERMAN, c: calculation('PRD', ['price', 'count']) },
  total: { value: '122.5', shown: '122,50 \u20ac', f: GERMAN, c: calculation('SUM', ['cost', 'base']) },
};
test('pdf.held: a German form that a viewer has saved gives the totals of the viewer', async () => {
  const old = await madeForm(withFields(POWER));
  const viewed = await typedInViewer(old, { count: '200' });
  const { next, answer } = await filled(old, { count: '200' });
  const now = await valuesIn(next);
  assert.deepEqual(
    ['cost', 'total'].map((n) => [now.get(n), viewed.get(n)?.held]),
    [
      ['225', '225'],
      ['235', '235'],
    ],
  );
  const after = (answer['fields'] as { name: string; after: string }[]).map((f) => f.after);
  assert.deepEqual(after, ['200', '225,00 \u20ac', '235,00 \u20ac']);
  assert.deepEqual(viewed.get('total')?.shown, '235,00 \u20ac');
  // The two others of the audit: 12,345 and 2, also in the look without groups.
  for (const style of [2, 3]) {
    const f = look(style);
    const sum = { value: '12.345', shown: '12,35', f, c: calculation('SUM', ['a', 'b']) };
    const form = await madeForm(
      withFields({ a: { value: '12.345', shown: '12,35', f }, b: { value: '', f }, sum }),
    );
    const done = await filled(form, { b: '2' });
    assert.equal((await valuesIn(done.next)).get('sum'), '14.345', String(style));
  }
  const { text = '' } = await readFile(old, { part: 'form' });
  assert.match(text, /1\.125, shown as 1,125 \u20ac/);
});

test('pdf.held: what is filled in is kept as a viewer keeps it, so its next total is right too', async () => {
  for (const [style, given, holds, shows, total] of [
    [0, '1,234.50', '1234.5', '1,234.50', '1,235.50'],
    [0, '(1,234.50)', '-1234.5', '-1,234.50', '-1,233.50'],
    [0, '1234.5', '1234.5', '1,234.50', '1,235.50'],
    [2, '1.234,50', '1234.5', '1.234,50', '1.235,50'],
    [2, '1,2340', '1.234', '1,23', '2,23'],
    // The owner writes English, also into a form that does not.
    [2, '1,234', '1234', '1.234,00', '1.235,00'],
    [2, '4,500 ', '4500', '4.500,00', '4.501,00'],
    [3, '1234,5', '1234.5', '1234,50', '1235,50'],
    [4, "1'234.50", '1234.5', "1'234.50", "1'235.50"],
  ] as const) {
    const f = look(style);
    const sum = { value: '0', f, c: calculation('SUM', ['a', 'b']) };
    const old = await madeForm(withFields({ a: { f }, b: { f, on: { K: typing(style) } }, sum }));
    const { next, answer } = await filled(old, { a: given });
    assert.equal((await valuesIn(next)).get('a'), holds, given);
    assert.equal((answer['fields'] as { after: string }[])[0]?.after, shows, given);
    const viewed = await typedInViewer(next, { b: '1' });
    assert.equal(viewed.get('sum')?.shown, total, given);
  }
  const share = await madeForm(
    withFields({
      a: { value: '200' },
      rate: { f: 'AFPercent_Format(1, 2);' },
      tax: { c: calculation('PRD', ['a', 'rate']) },
    }),
  );
  const { next } = await filled(share, { rate: '19%' });
  assert.deepEqual([(await valuesIn(next)).get('rate'), (await valuesIn(next)).get('tax')], ['0.19', '38']);
  assert.equal((await typedInViewer(next, { a: '300' })).get('tax')?.held, '57');
});

test('pdf.held: what can mean two numbers, or another currency, is asked about and not written', async () => {
  const old = await madeForm(
    withFields({
      money: { f: look(2, 2, ' \u20ac') },
      plain: { f: look(0) },
      rate: { f: 'AFPercent_Format(1, 2);' },
      note: {},
    }),
  );
  for (const [name, given, says] of [
    ['money', '1.234', /"money" shows a comma before the fraction, so "1\.234" can be 1234 or 1,2340/],
    ['money', '20 $', /"money" counts in EUR, and this is in \$/],
    ['plain', '5 EUR', /"plain" shows a number without a currency/],
    ['rate', '19', /"rate" shows a share\. Give it with its sign, as 19%/],
  ] as const)
    await refuses(filled(old, { [name]: given }), says, 'invalid_argument');
  const { next } = await filled(old, { money: '1.234.567 \u20ac', plain: 'see below', note: '1.234' });
  const now = await valuesIn(next);
  assert.deepEqual([now.get('money'), now.get('plain'), now.get('note')], ['1234567', 'see below', '1.234']);
});

test('pdf.held: a field that shows another number than it holds is named and never counted', async () => {
  const f = look(2);
  const sum = { value: '10', shown: '10,00', f, c: calculation('SUM', ['a', 'b']) };
  const b = { value: '', f };
  for (const [value, shown, isRead] of [
    ['10', '12,00', false],
    ['1.234', '1.234', false],
    ['', '7,00', false],
    ['10', '10,00', true],
    ['10', '10.00', true],
    ['-0.004', '0,00', true],
    ['1234.5', '1 234,50', true],
    ['10', '', true],
  ] as const) {
    const { answer } = await filled(await madeForm(withFields({ a: { value, shown, f }, b, sum })), {
      b: '2',
    });
    assert.equal(isNamed(notesOf(answer), 'sum'), !isRead, `${value} shown as ${shown}`);
    if (!isRead) assert.match(notesOf(answer), /"a" shows another number than the one that it holds/);
  }
  const red = look(2, 2, '', 1);
  const less = await madeForm(withFields({ a: { value: '-10', shown: '10,00', f: red }, b, sum }));
  assert.equal((await valuesIn((await filled(less, { b: '2' })).next)).get('sum'), '-8');
  // A total that is right already, under a picture of another one, is drawn anew.
  const stale = { ...sum, value: '5', shown: '2,00' };
  const old = await madeForm(withFields({ a: { value: '3', shown: '3,00', f }, b, sum: stale }));
  const { answer } = await filled(old, { b: '2' });
  assert.deepEqual((answer['fields'] as object[])[1], {
    ...{ name: 'sum', beside: 'left: sum', before: '2,00', after: '5,00' },
  });
});

test('pdf.held: a picture that is off by more than its last place leaves open is another number', async () => {
  const f = look(2, 0);
  const sum = { value: '10', shown: '10', f, c: calculation('SUM', ['a', 'b']) };
  const b = { value: '', f };
  for (const [value, shown, isRead] of [
    ['10', '11', false],
    ['10', '9', false],
    ['10.5', '10', true],
    ['10.5', '11', true],
  ] as const) {
    const { answer } = await filled(await madeForm(withFields({ a: { value, shown, f }, b, sum })), {
      b: '2',
    });
    assert.equal(isNamed(notesOf(answer), 'sum'), !isRead, `${value} shown as ${shown}`);
  }
  // A total that is right already, and is shown as the number beside it.
  const old = await madeForm(
    withFields({ a: { value: '10', shown: '10', f }, b, sum: { ...sum, value: '12', shown: '11' } }),
  );
  const { next, answer } = await filled(old, { b: '2' });
  assert.deepEqual((answer['fields'] as object[])[1], {
    ...{ name: 'sum', beside: 'left: sum', before: '11', after: '12' },
  });
  assert.deepEqual((await picturesIn(next)).get('sum'), ['12']);
});
test('pdf.held: the least and the most of numbers with many places are proved as they are rounded', async () => {
  for (const [way, held] of [
    ['MIN', '1.000001'],
    ['MAX', '2.000001'],
  ] as const) {
    const old = await madeForm(
      withFields({
        ...{ a: { value: '1.0000009' }, b: { value: '' }, d: { value: '2.0000009' } },
        ...{ c: { value: '1.0000006' }, sum: { c: calculation(way, ['a', 'b', 'c', 'd']) } },
      }),
    );
    // Rounded up and down, and in any order.
    const { next, answer } = await filled(old, { b: '2.0000004' });
    assert.ok(!isNamed(notesOf(answer), 'sum'), notesOf(answer));
    assert.equal((await valuesIn(next)).get('sum'), held, way);
  }
});
test('pdf.held: a value that is no text is not taken for nothing', async () => {
  const given = (value: (pdf: PDFDocument) => Parameters<PDFDocument['context']['assign']>[1]) =>
    madeForm((pdf) => {
      withFields({ a: {}, b: {}, sum: { value: '9', c: calculation('SUM', ['a', 'b']) } })(pdf);
      pdf.getForm().getTextField('a').acroField.dict.set(PDFName.of('V'), value(pdf));
    });
  for (const [kind, old] of [
    ['a number', await given(() => PDFNumber.of(1500.5))],
    ['a name', await given(() => PDFName.of('1500'))],
    ['a stream', await given((pdf) => pdf.context.register(pdf.context.stream('1500')))],
  ] as const) {
    const { next, answer } = await filled(old, { b: '2' });
    assert.match(notesOf(answer), /Not worked out again: "sum"\. What stands in "a" cannot be read/, kind);
    assert.equal((await valuesIn(next)).get('sum'), '9', kind);
  }
});

const SAYS = /The form has scripts that may set other fields\. None was run, so look at its totals\./;
test('pdf.scripts: a script on a total is told of, also where the total is only named or keeps its value', async () => {
  const V = 'this.getField("b").value = event.value + 1;';
  const c = 'event.value = this.getField("a").value * 0.19;';
  for (const [which, total] of [
    ['another script', { value: '1', c, on: { V } }],
    ['a look of its own', { c: calculation('SUM', ['a']), f: 'event.value = "x" + event.value;', on: { V } }],
    ['no room', { c: calculation('SUM', ['a']), most: 1, on: { V } }],
    ['the same value', { value: '99', c: calculation('MAX', ['a', 'z']), on: { V } }],
  ] as const) {
    const fields = { a: { value: '1' }, z: { value: '99' }, b: { value: '0' }, total };
    const old = await madeForm(withFields(fields));
    assert.match(notesOf((await filled(old, { a: '12' })).answer), SAYS, which);
    // The viewer does run it, whatever becomes of the total.
    assert.notEqual((await typedInViewer(old, { a: '12' })).get('b')?.held, '0', which);
  }
});

test('pdf.scripts: a script that sets another field in a hidden way is told of', async () => {
  const other = 'this.getField("b").value';
  for (const c of [
    ...[
      `event.value = 1; ${other} <<= 1;`,
      `event.value = 1; ${other} >>= 1;`,
      `event.value = 1; ${other} >>>= 1;`,
    ],
    `var event = this.getField("b"); event.value = 5;`,
    `var x = 1; event.value = x\n++${other};`,
    `event.value = 1; // a\u2028${other} = 5;`,
    `event.value = 1; if (true) /"/; ${other} = 5; /"/;`,
    `var x = 1; x\n--> /*\n${other} = 5; /* */`,
  ]) {
    const old = await madeForm(withFields({ a: { value: '1' }, b: { value: '3' }, t: { value: '1', c } }));
    assert.match(notesOf((await filled(old, { a: '2' })).answer), SAYS, c);
  }
  const named = (js: string) =>
    madeForm((pdf) => {
      withFields({ a: { value: '1' }, b: { value: '3' } })(pdf);
      const names = [PDFString.of('!ADBE::0100_Totals'), scriptIn(pdf, js)];
      pdf.catalog.set(PDFName.of('Names'), pdf.context.obj({ JavaScript: { Names: names } }));
    });
  assert.match(notesOf((await filled(await named(`${other} = 5;`), { a: '2' })).answer), SAYS);
  const idle = await named('if (typeof xfa_version == "undefined") var xfa_version = 1;');
  assert.deepEqual((await filled(idle, { a: '2' })).answer['notes'], []);
});

test('pdf.scripts: scripts of the older description that run after a value was given are told of', async () => {
  const says = /The form had scripts that set or check fields in Adobe/;
  const older = (within: string) =>
    madeForm((pdf) => {
      withFields({ a: { value: '1' } })(pdf);
      const text = `<template><field name="a">${within}</field></template>`;
      const stream = pdf.context.register(pdf.context.stream(text));
      pdf.getForm().acroForm.dict.set(PDFName.of('XFA'), pdf.context.obj([PDFString.of('template'), stream]));
    });
  const script = '<script>b.rawValue = this.rawValue * 2;</script>';
  for (const [within, isSaid] of [
    [`<event activity="exit">${script}</event>`, true],
    [`<event name="e" activity='change'>${script}</event>`, true],
    [`<validate>${script}</validate>`, true],
    [`<x:calculate><x:script>1</x:script></x:calculate>`, true],
    [`<x:event activity="exit"><x:script contentType="a/b">b = 1</x:script></x:event>`, true],
    [`<event activity="initialize">${script}</event>`, false],
    [`<validate formatTest="error"/><event activity="initialize">${script}</event>`, false],
    [`<validate nullTest="error"><message/></validate><event activity="exit"/>`, false],
    [`<event activity="exit"><script/></event>`, false],
  ] as const) {
    const { answer } = await filled(await older(within), { a: '2' });
    assert.equal(says.test(notesOf(answer)), isSaid, within);
  }
});

test('pdf.held: the check finds each of these errors by itself', async () => {
  const l = await library();
  const [f, old] = [look(2), await madeForm(withFields(POWER))];
  const check = async (
    made: Buffer,
    given: Record<string, string>,
    told: Told = {},
    pictures?: ReadonlyMap<string, readonly string[]>,
  ): Promise<void> => {
    const next = await loaded(l, made, false);
    numbersIn(l, next, given);
    totalsIn(l, await loaded(l, old, false), next, given, told, pictures);
  };
  const { next } = await filled(old, { count: '200' });
  const changed = async (name: string, value: string, shown?: string): Promise<Buffer> => {
    const pdf = await loaded(l, next, false);
    const field = pdf.getForm().getTextField(name);
    if (shown !== undefined) {
      field.setText(shown);
      pdf.getForm().updateFieldAppearances();
    }
    field.acroField.setValue(PDFHexString.fromText(value));
    return Buffer.from(await pdf.save({ updateFieldAppearances: false }));
  };
  await check(next, { count: '200' });
  for (const [made, given, says, pictures] of [
    [await changed('cost', '225000', '225.000,00 \u20ac'), '200', /"cost" is not what the form works out/],
    [await changed('count', '2.000', '2.000'), '2000', /"count" holds 2\.000, and that is not what/],
    [await changed('count', '200,0', '200,0'), '200,0', /"count" does not hold its number as programs/],
    [await changed('count', '200', '300'), '200', /"count" does not show 200/],
    [next, '200', /"price" shows another number than it holds/, new Map([['price', ['1.125,000 \u20ac']]])],
  ] as const)
    await assert.rejects(check(made, { count: given }, {}, pictures), says);
  // Read as people read it, but only where the answer says that programs count it otherwise.
  const typed = await madeForm(
    withFields({ a: { value: '1.234,50', f }, b: { f }, sum: { f, c: calculation('SUM', ['a', 'b']) } }),
  );
  const { next: later } = await filled(typed, { b: '1' });
  const [was, now] = [await loaded(l, typed, false), await loaded(l, later, false)];
  assert.throws(
    () => totalsIn(l, was, now, { b: '1' }, {}),
    /programs for forms count "a" as another number/,
  );
  assert.deepEqual(totalsIn(l, was, now, { b: '1' }, { apart: ['a'] }), { sum: '1235.5' });
});

const SHARE = 'AFPercent_Format(1, 2);';
/** Every whole percent up to ten times as much as there is, and some with places: what is held, and what is seen. */
const SHARES = [...Array.from({ length: 1001 }, (_, i) => i * 10), 1, 5, 75, 125, 1005, 9999].map(
  (tenths) => ({
    given: `${(tenths / 10).toString().replace('.', ',')}%`,
    held: (tenths / 1000).toString(),
    seen: `${(tenths / 10)
      .toFixed(1)
      .replace('.', ',')
      .replace(/^(\d)(\d{3}),/, '$1.$2,')}%`,
  }),
);
test('pdf.shares: every whole percent is shown, held and proved as what it is', async () => {
  const look = lookOf(SHARE);
  assert.ok(look != null);
  for (const { given, held, seen } of SHARES) {
    assert.equal(seenFor(held, look), seen);
    const value = givenTo(given, look);
    assert.ok(value !== null && 'value' in value, given);
    assert.equal(format(value.value), held);
  }
  // The whole way for as many as one form holds, and the viewer as the judge of some.
  const some = SHARES.filter((_, i) => i % 10 === 0 || i > 1000);
  const all: Record<string, Made> = Object.fromEntries(some.map((_, i) => [`r${i}`, { f: SHARE }]));
  const old = await madeForm(withFields(all));
  const { next, answer } = await filled(old, Object.fromEntries(some.map((s, i) => [`r${i}`, s.given])));
  const [now, after] = [await valuesIn(next), answer['fields'] as { name: string; after: string }[]];
  for (const [i, { held, seen }] of some.entries()) {
    assert.equal(now.get(`r${i}`), held);
    assert.equal(after.find((f) => f.name === `r${i}`)?.after, seen);
  }
  const typed = { r1: '0,1', r2: '0,5', r3: '1' };
  const viewed = await typedInViewer(old, typed);
  assert.deepEqual(
    Object.keys(typed).map((n) => viewed.get(n)?.shown),
    ['10,0%', '50,0%', '100,0%'],
  );
});
test('pdf.shares: a total of shares that makes a whole is worked out, and a saved one is read rightly', async () => {
  const sum = { f: SHARE, c: calculation('SUM', ['a', 'b']) };
  const old = await madeForm(
    withFields({ a: { value: '0.4', shown: '40,0%', f: SHARE }, b: { f: SHARE }, sum }),
  );
  const { next, answer } = await filled(old, { b: '60%' });
  assert.equal((await valuesIn(next)).get('sum'), '1');
  assert.equal((answer['fields'] as { after: string }[])[1]?.after, '100,0%');
  const { text = '' } = await readFile(next, { part: 'form' });
  assert.match(text, /"a" .*0\.4, shown as 40,0%/);
  assert.match(text, /"sum" .*1, shown as 100,0%/);
});
test('pdf.shares: more than all that is given with its sign is sure, and one that stands there without it is not', async () => {
  const sum = { f: SHARE, c: calculation('SUM', ['a', 'b']) };
  const form = (shown: string, value: string): Promise<Buffer> =>
    madeForm(withFields({ a: { value, shown, f: SHARE }, b: { f: SHARE }, sum }));
  const { next, answer } = await filled(await form('40,0%', '0.4'), { b: '120%' });
  assert.equal((await valuesIn(next)).get('sum'), '1.6');
  assert.equal((answer['fields'] as { after: string }[])[1]?.after, '160,0%');
  const unsure = await filled(await form('', '19'), { b: '20%' });
  assert.ok(isNamed(notesOf(unsure.answer), 'sum'));
});
test('pdf.parents: what stands over a field says how it is shown and worked out, for the check too', async () => {
  const under = (keys: Record<string, string>, name: string) => (pdf: PDFDocument) => {
    withFields({ a: { value: '1' }, 'over.b': { value: '' }, 'over.sum': { value: '0' } })(pdf);
    const form = pdf.getForm();
    const parent = form.getTextField(`over.${name}`).acroField.getParent();
    const AA = Object.fromEntries(Object.entries(keys).map(([k, js]) => [k, scriptIn(pdf, js)]));
    parent?.dict.set(PDFName.of('AA'), pdf.context.obj(AA));
    form.acroForm.dict.set(PDFName.of('CO'), pdf.context.obj([form.getField('over.sum').ref]));
  };
  const shown = await madeForm(under({ F: GERMAN }, 'b'));
  assert.equal(
    (await valuesIn((await filled(shown, { 'over.b': '1.234,50' })).next)).get('over.b'),
    '1234.5',
  );
  const worked = await madeForm(under({ C: calculation('SUM', ['a']) }, 'sum'));
  assert.equal((await valuesIn((await filled(worked, { a: '7' })).next)).get('over.sum'), '7');
});
/** Signs that the fonts of the checkout lack. Some are in a font that every Mac has. */
const LETTERS: Record<string, { name: string; isOnMac: boolean } | undefined> = {
  ...{ '\u20ba': { name: 'TRY', isOnMac: true }, '\u20bd': { name: 'RUB', isOnMac: true } },
  ...{ '\u20b9': { name: 'INR', isOnMac: true }, '\u20aa': { name: 'ILS', isOnMac: true } },
  ...{ '\u0e3f': { name: 'THB', isOnMac: false }, '\u20b8': { name: 'KZT', isOnMac: false } },
  ...{ '\u20be': { name: 'GEL', isOnMac: false }, '\u20bc': { name: 'AZN', isOnMac: false } },
};
test('pdf.currencies: forms in every currency can be filled, and show their sign', async () => {
  const signs = [
    ' z\u0142',
    ' K\u010d',
    ' \u20ba',
    ' \u20bd',
    ' \u20b9',
    ' \u20aa',
    ' \u0440\u0443\u0431.',
    ' Ft',
    ' \u00a3',
    ' \u20ac',
    ' \u0e3f',
    ' \u20b8',
    ' \u20be',
    ' \u20bc',
  ];
  const all: Record<string, Made> = {};
  for (const [i, sign] of signs.entries()) {
    all[`a${i}`] = { f: look(2, 2, sign) };
    all[`s${i}`] = { f: look(2, 2, sign), c: calculation('SUM', [`a${i}`]) };
  }
  const old = await madeForm(withFields(all));
  const { next, answer } = await filled(old, Object.fromEntries(signs.map((_, i) => [`a${i}`, '1.500,50'])));
  const pictures = await picturesIn(next);
  const after = new Map(
    (answer['fields'] as { name: string; after: string }[]).map((f) => [f.name, f.after]),
  );
  for (const [i, sign] of signs.entries())
    for (const name of [`a${i}`, `s${i}`]) {
      // Where no font here has the sign, its three letters stand before the number: no sum is without its currency.
      const code = LETTERS[sign.trim()];
      const isDrawn = code === undefined || (code.isOnMac && signsFile() !== null);
      const shows = isDrawn ? `1.500,50${sign}` : `${code.name} 1.500,50`;
      assert.equal(after.get(name)?.trim(), shows);
      assert.equal(pictures.get(name)?.join('').trim(), shows);
    }
  // A name goes the same way: no letter becomes a question mark.
  const named = await filled(await madeForm(), { name: 'Pawe\u0142 K\u0159\u00ed\u017e' });
  assert.deepEqual((await picturesIn(named.next)).get('name'), ['Pawe\u0142 K\u0159\u00ed\u017e']);
});
