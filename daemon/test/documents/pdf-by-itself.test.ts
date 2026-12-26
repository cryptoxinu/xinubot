import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDict, PDFDocument, PDFName, type PDFObject, PDFString } from '@cantoo/pdf-lib';
import { isAway } from '../../src/documents/patch/loads.ts';
import { waysLeft } from '../../src/documents/pdf/by-itself.ts';
import { checkFilled } from '../../src/documents/pdf/compare.ts';
import type { JsonObject } from '@xinu/proto';
import { refuses } from './support/books.ts';
import { carried } from './support/hands.ts';
import { madeForm } from './support/made.ts';
import { officeForm, signedForm, signer } from './support/signed.ts';

const N = (name: string): PDFName => PDFName.of(name);
const TO = 'https://example.org/in';
const send = { S: 'SubmitForm', F: { FS: 'URL', F: PDFString.of(TO) } };
const open = { S: 'URI', URI: PDFString.of(TO) };
const script = (words: string) => ({ S: 'JavaScript', JS: PDFString.of(words) });

/** The place of a field on its page. */
const placeOf = (pdf: PDFDocument, name: string): PDFDict =>
  pdf.getForm().getField(name).acroField.getWidgets()[0]?.dict ?? assert.fail(name);
type Act = Parameters<PDFDocument['context']['obj']>[0];
const at = (pdf: PDFDocument, d: PDFDict, key: string, act: object): void =>
  d.set(N(key), pdf.context.obj(act as Act) as PDFObject);
const fill = { op: 'fill', fields: { name: 'Ana Moreau' } } as const;
const notesOf = (answer: JsonObject): string => JSON.stringify(answer['notes']);

test('pdf.itself: what starts by itself and leads out is not in the copy and is named, and the rest stays', async () => {
  const old = await madeForm((pdf) => {
    const button = pdf.getForm().createButton('send');
    button.addToPage('Send', pdf.getPage(0), { x: 50, y: 300, width: 60, height: 20 });
    pdf.getForm().updateFieldAppearances();
    at(pdf, pdf.catalog, 'OpenAction', { S: 'Named', N: 'FirstPage', Next: [send] });
    at(pdf, pdf.catalog, 'AA', { WC: script('this.mailDoc(false, "a@example.org")') });
    at(pdf, pdf.getPage(0).node, 'AA', {
      ...{ O: { S: 'Launch', F: PDFString.of('other.pdf') }, C: { S: 'Hide', T: PDFString.of('send') } },
    });
    at(pdf, placeOf(pdf, 'name'), 'AA', { Bl: open, K: script('AFNumber_Keystroke(2, 0, 0, 0, "", true);') });
    at(pdf, placeOf(pdf, 'town'), 'A', send);
    at(pdf, placeOf(pdf, 'send'), 'A', send);
  });
  assert.equal((await waysLeft(old)).length, 4);
  const { next, answer } = await carried(old, fill);
  assert.match(notesOf(answer), /Not in the copy.*sending the form: https:\/\/example\.org\/in/);
  for (const says of [/starting a program or another file: other\.pdf/, /opening an address/, /mailDoc/])
    assert.match(notesOf(answer), says);
  assert.deepEqual(await waysLeft(next), []);

  const pdf = await PDFDocument.load(next);
  assert.equal(pdf.catalog.has(N('OpenAction')), false);
  const events = (d: PDFDict): string[] => d.lookup(N('AA'), PDFDict).keys().map(String);
  assert.deepEqual([events(pdf.getPage(0).node), events(placeOf(pdf, 'name'))], [['/C'], ['/K']]);
  assert.deepEqual(
    ['town', 'send'].map((name) => placeOf(pdf, name).has(N('A'))),
    [false, true],
    'a button waits for whoever presses it',
  );
});

test('pdf.itself: a jump in the file and the scripts that work out and check fields stay without a word', async () => {
  const old = await madeForm((pdf) => {
    at(pdf, pdf.catalog, 'OpenAction', { S: 'GoTo', D: [pdf.getPage(0).ref, 'Fit'] });
    at(pdf, placeOf(pdf, 'town'), 'AA', { F: script('AFNumber_Format(2, 0, 0, 0, "\\u20ac", true);') });
  });
  const { next, answer } = await carried(old, fill);
  assert.ok(next.subarray(0, old.length).equals(old));
  assert.doesNotMatch(notesOf(answer), /Not in the copy/);
  assert.deepEqual(await waysLeft(next), []);
  assert.ok((await PDFDocument.load(next)).catalog.has(N('OpenAction')));
});

test('pdf.itself: a script that the form may work with stays, and is told', async () => {
  const hidden = 'var a = "submit"; this[a + "Form"]("https://example.org")';
  for (const [words, says] of [
    ['event.value = 1; this.submitForm("https://example.org")', /submitForm/],
    [hidden, /may hide what it does/],
  ] as const) {
    const old = await madeForm((pdf) => {
      at(pdf, placeOf(pdf, 'town'), 'AA', { K: script(words) });
      at(pdf, pdf.catalog, 'Names', {
        JavaScript: { Kids: [{ Names: [PDFString.of('a'), script(words)] }] },
      });
    });
    const { next } = await carried(old, fill);
    const left = await waysLeft(next);
    assert.equal(left.length, 1);
    assert.match(left[0] ?? '', says);
  }
});

test('pdf.itself: a form that its publisher has certified keeps all of it, and that is told', async (t) => {
  const more = (pdf: PDFDocument): void => at(pdf, pdf.catalog, 'OpenAction', send);
  const { next, answer } = await carried(await signedForm(signer(t), { as: 'certified', more }), fill);
  assert.doesNotMatch(notesOf(answer), /Not in the copy, as it would/);
  assert.deepEqual(await waysLeft(next), [`sending the form: ${TO}`]);
});

test('pdf.itself: a form that is written anew goes without it as well', async (t) => {
  const sign = signer(t);
  const office = await PDFDocument.load(await officeForm(sign), { updateMetadata: false });
  at(office, office.catalog, 'OpenAction', send);
  const old = Buffer.from(await office.save({ useObjectStreams: false, updateFieldAppearances: false }));
  const { next, answer } = await carried(old, fill);
  assert.match(notesOf(answer), /Not in the copy, as it would.*sending the form/);
  assert.deepEqual(await waysLeft(next), []);
  assert.equal(next.includes('example.org'), false);
});

test('pdf.itself: the check refuses a copy that has it still', async () => {
  const old = await madeForm((pdf) => at(pdf, pdf.catalog, 'OpenAction', send));
  await refuses(checkFilled(old, old, {}), /start by itself/, 'tool_failed');
});

test('loads.away: an address on another computer counts, a path on a disk does not', () => {
  const away = ['https://example.org/a.dotx', '//host/a.dotx', '\\\\host\\a.dotx', 'file://host/a.dotx'];
  const more = ['file:///\\\\host\\a.dotx', 'file:///%5C%5Chost%5Ca.dotx', 'ftp://example.org/a'];
  for (const x of [...away, ...more]) assert.ok(isAway(x), x);
  const own = [
    'file:///C:\\Templates\\a.dotx',
    'C:\\a.dotx',
    'media/a.png',
    'file:///templates/a.dotx',
    '../100%.png',
  ];
  for (const x of own) assert.equal(isAway(x), false, x);
});
