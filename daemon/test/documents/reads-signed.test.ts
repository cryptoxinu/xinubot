import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS } from '../../src/documents/limits.ts';
import { type Ask, parse } from '../../src/documents/parse.ts';
import type { ReadArgs } from '../../src/documents/text.ts';
import { oneSheet } from '../fixtures/workbooks/book.ts';
import { makeWord, para, run } from '../fixtures/workbooks/docs.ts';
import { TODAY, tagOf } from './support/books.ts';
import { asks, draws, over, placeOf, scrawl } from './support/hands.ts';
import { certificate, signedBy } from './support/signed-office.ts';
import { officeForm, signedForm, signer } from './support/signed.ts';

/** What the reader's process answers. */
const said = async (bytes: Buffer, name: string, ask: Ask): Promise<string> => {
  const files = { input: { name, tag: tagOf(bytes) } };
  const { answer } = await parse({ files, today: TODAY, ask, withEntries: false }, () => bytes);
  return ((answer['notes'] ?? answer['warnings'] ?? []) as string[]).join('\n');
};
const notes = (bytes: Buffer, o: ReadArgs = {}, name = 'a.pdf'): Promise<string> =>
  said(bytes, name, { op: 'read', ...o });
const mapOf = (bytes: Buffer): Promise<string> => said(bytes, 'a.xlsx', { op: 'describe' });
const captions = ['Rent', 'Signature of tenant', 'Signature of landlord'];

test('read.signed: who reads a PDF is told that it is signed, by whom and when, before anybody tries a change', async (t) => {
  const byHand = await asks(captions, { q1: 'Robin Example' }, (pdf) => void over(pdf, 'Ink', placeOf(2)));
  for (const part of ['outline', 'text', 'form'] as const) {
    assert.match(
      await notes(byHand, { part }),
      /^The file is signed: .*Robin Example.*drawn by hand.*only when the owner orders it/m,
    );
  }
  const inPage = await asks(captions, {}, (pdf) => draws(pdf, scrawl(placeOf(1))));
  assert.match(
    await notes(inPage),
    /is signed: a signature at "Signature of tenant" is part of page 1 itself/,
  );
  assert.match(
    await notes(await signedForm(signer(t), { as: 'person', isSeen: true })),
    /is signed: .*digital/,
  );
});
test('read.signed: a blank form, and one that only its publisher has signed, are not called signed', async (t) => {
  for (const blank of [
    await asks(captions),
    await officeForm(signer(t)),
    await signedForm(signer(t), { as: 'certified' }),
  ])
    for (const part of ['outline', 'form'] as const)
      assert.doesNotMatch(await notes(blank, { part }), /is signed|looked at/);
});
test('read.signed: a Word file and a workbook say it too, with the day', async (t) => {
  const cert = certificate(t);
  const letter = makeWord({ body: para(run('We agree.')) });
  const book = oneSheet([['Item'], ['Tea']]);
  const signed = /^The file is signed: .*Ana Example.*2026-03-04/m;
  assert.match(await notes(signedBy(letter, cert), {}, 'a.docx'), signed);
  assert.doesNotMatch(await notes(letter, {}, 'a.docx'), /signed/);
  const typed = makeWord({ body: para(run('Signature: Robin Example')) });
  assert.match(await notes(typed, {}, 'a.docx'), /is signed: .*Robin Example/);
  assert.match(await mapOf(signedBy(book, cert)), signed);
  assert.equal(await mapOf(book), '');
});
test('read.signed: a file that a change would not take is read all the same, and says what was not looked at', async (t) => {
  const letter = makeWord({ body: `${para(run('We agree.'))}<!-- a remark -->` });
  assert.match(await notes(letter, {}, 'a.docx'), /^Whether it is signed was not checked\.$/m);
  // A digital signature is found before the text is taken apart.
  assert.match(await notes(signedBy(letter, certificate(t)), {}, 'a.docx'), /is signed: .*Ana Example/);
  const limits: { editBytes: number } = LIMITS;
  const was = limits.editBytes;
  t.after(() => void (limits.editBytes = was));
  limits.editBytes = 100;
  assert.equal(await mapOf(oneSheet([['Item'], ['Tea']])), 'Whether it is signed was not checked.');
});
test('read.signed: a very large PDF is not opened again for it, and only a digital signature is told', async (t) => {
  const fat = async (more: Buffer): Promise<string> => {
    // What stands before the end of the file and belongs to no object is passed over.
    const at = more.lastIndexOf('startxref');
    const filler = Buffer.alloc(20_000_000, '% nothing\n');
    return notes(Buffer.concat([more.subarray(0, at), filler, more.subarray(at)]));
  };
  const drawn = await asks(captions, {}, (pdf) => void over(pdf, 'Ink', placeOf(2)));
  assert.doesNotMatch(await fat(drawn), /signature|signed/);
  assert.match(
    await fat(await signedForm(signer(t), { as: 'person' })),
    /holds a digital signature, and who has signed could not be read/,
  );
});
