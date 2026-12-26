import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { PDFDocument } from '@cantoo/pdf-lib';
import { ownersPart, valuesIn } from '../../src/documents/pdf/read.ts';
import { below } from '../support/core-tools.ts';
import { checkShown } from '../../src/documents/pdf/signed-pages.ts';
import { readFile, refuses } from './support/books.ts';
import { withFields } from './support/calculated.ts';
import { editTools, made } from './support/edits.ts';
import { asks, carried, draws, over, placeOf, scrawl, wholeOf } from './support/hands.ts';
import { madeForm } from './support/made.ts';

const notesOf = (answer: JsonObject): string => (answer['notes'] as string[]).join('\n');
const outOf = (answer: JsonObject): string[] => (answer['takenOut'] ?? []) as string[];
const NAME = 'Robin Example';
const words = ['Rent', 'Signature of tenant', 'Signature of landlord'];
/** A lease of two pages: the rent on the first one, and a second one with a line of its own. */
const second = (pdf: PDFDocument): void =>
  pdf.addPage([595, 842]).drawText('House rules', { x: 50, y: 700, size: 12 });
/** Signed by one in the field and by the other one with a pen on a tablet. */
const signed = (): Promise<Buffer> =>
  asks(words, { q0: '900', q1: NAME }, (pdf) => {
    over(pdf, 'Ink', placeOf(2));
    second(pdf);
  });
/** The signature of the tenant is a part of the page. */
const flat = (): Promise<Buffer> => asks(words, { q0: '900' }, (pdf) => draws(pdf, scrawl(placeOf(1))));
const changed = (): Promise<Buffer> => asks(words, { q0: '950' }, second);

describe('pdf.signed_pages', () => {
  it('single pages of a signed file stay as they are, and one line says that the signatures are still there', async () => {
    for (const old of [await signed(), await flat()]) {
      const { next, answer } = await carried(old, { op: 'pages', keep: '1' });
      assert.match(
        notesOf(answer),
        /The signatures on page 1 of the old file are still there, as nothing on them was changed\./,
      );
      assert.deepEqual(outOf(answer), []);
      const { drawn, fixed, looks, owners } = await ownersPart(next);
      assert.deepEqual([...owners.keys()].sort(), ['q1', 'q2'], 'each field is still known by its own name');
      assert.ok(drawn.length + fixed.length + looks.size > 0, 'somebody has signed the new file too');
    }
    // A page without any is given without a word about it.
    const { answer } = await carried(await signed(), { op: 'pages', keep: '2' });
    assert.doesNotMatch(notesOf(answer), /signature/i);
  });
  it('beside changed pages the field, the drawn and the typed one come off, and each is named', async () => {
    const change = { op: 'pages', keep: '2', add: '1', isAltered: true } as const;
    const { next, answer } = await carried(await changed(), change, await signed());
    assert.match(
      notesOf(answer),
      /^Of the second file: Changed pages stand in the new file, so the old signature is not in it/m,
    );
    assert.equal(outOf(answer).length, 2);
    assert.match(outOf(answer).join('\n'), /Robin Example/);
    assert.match(outOf(answer).join('\n'), /Signature of landlord.*drawn by hand/);
    const whole = await wholeOf(next);
    assert.doesNotMatch(whole, /Robin|\/Ink/);
    assert.match(whole, /900/, 'the rest of the page is as it was');
  });
  it('beside changed pages one that is part of its page is refused with the reason, until the owner says it is blank', async () => {
    const change = { op: 'pages', keep: '1', add: '1', isAltered: true } as const;
    const [mine, theirs] = [await changed(), await flat()];
    await refuses(
      carried(mine, change, theirs),
      /is part of page 1 itself.*beside changed pages.*signed: "blank"/s,
      'needs_app',
    );
    const { answer } = await carried(mine, { ...change, onSigned: 'blank' }, theirs);
    assert.deepEqual(outOf(answer), []);
  });
  it('beside changed pages one behind By is refused, and a pen line above a party is told of', async () => {
    const change = { op: 'pages', keep: '1', add: '1', isAltered: true } as const;
    const page = (more: (pdf: PDFDocument) => void): Promise<Buffer> => asks(['Rent'], { q0: '900' }, more);
    const by = await page((pdf) =>
      pdf.getPage(0).drawText('By: /s/ Robin Example', { x: 50, y: 200, size: 10 }),
    );
    await refuses(carried(await changed(), change, by), /is part of page 1 itself/, 'needs_app');
    const pen = await page((pdf) => {
      pdf.getPage(0).drawText('Tenant', { x: 50, y: 200, size: 10 });
      draws(pdf, scrawl([52, 214, 160, 236]));
    });
    const { answer } = await carried(await changed(), change, pen);
    assert.deepEqual(outOf(answer), []);
    assert.match(
      notesOf(answer),
      /Nobody can tell from here whether somebody has signed: page 1, at "Tenant"/,
    );
  });
  it('a page that was taken alone first loses its signature beside changed pages all the same', async () => {
    const { next: alone } = await carried(await signed(), { op: 'pages', keep: '1' });
    assert.match(await wholeOf(alone), /Robin/);
    const change = { op: 'pages', keep: '1', add: '1', isAltered: true } as const;
    const { next, answer } = await carried(await changed(), change, alone);
    assert.equal(outOf(answer).length, 2, notesOf(answer));
    assert.match(outOf(answer).join('\n'), /Robin Example/);
    const whole = await wholeOf(next);
    assert.doesNotMatch(whole, /Robin|\/Ink/);
    assert.match(whole, /900/, 'the rest of the page is as it was');
  });
  it('a page that is taken unchanged keeps what nobody can judge, and the owner is told of it', async () => {
    const old = await asks(words, { q1: 'robin' }, second);
    const { next, answer } = await carried(old, { op: 'pages', keep: '1' });
    assert.match(notesOf(answer), /Nobody can tell from here whether somebody has signed: page 1/);
    assert.equal((answer['pictures'] as string[]).length, 1);
    assert.match(await wholeOf(next), /robin/);
    for (const more of [{ keep: '2' }, { keep: '1', onSigned: 'blank' }] as const)
      assert.doesNotMatch(notesOf((await carried(old, { op: 'pages', ...more })).answer), /Nobody can tell/);
  });
  it('by the word of the owner they come off single pages too', async () => {
    const { next, answer } = await carried(await signed(), { op: 'pages', keep: '1', onSigned: 'take_out' });
    assert.equal(outOf(answer).length, 2);
    assert.doesNotMatch(await wholeOf(next), /Robin|\/Ink/);
  });
});

test('pdf.pages: a page whose field shows a share is taken as it is, and another picture is caught', async () => {
  const f = 'AFPercent_Format(1, 2);';
  const form = (shown: string): Promise<Buffer> =>
    madeForm(withFields({ a: { value: '0.4', shown, f }, b: { value: 'free' } }));
  const old = await form('40,0%');
  const { next } = await carried(old, { op: 'pages', keep: '1' });
  assert.match((await readFile(next, { part: 'text' })).text ?? '', /0\.4/);
  await checkShown(old, [0], next, 0);
  const { next: other } = await carried(await form('50,0%'), { op: 'pages', keep: '1' });
  await assert.rejects(checkShown(old, [0], other, 0), /shows something else in the new file/);
});

test('pdf.signed_pages: the bot knows its own copy again, also a page of it, and no old signature comes beside it', async (t) => {
  const x = await editTools(t);
  x.put('papers/lease.pdf', await signed());
  const w = await x.p.atWork();
  const pdf = async (from: string, to: string, more: JsonObject): Promise<JsonObject> => {
    await x.call(w, 'doc', { op: 'read', source: { path: x.path(from) } });
    const c = await x.call(w, 'doc', {
      ...{ op: 'pdf', source: { path: x.path(from) }, to: x.path(to) },
      ...more,
    });
    return made(c);
  };
  const add = { source: { path: x.path('lease.pdf') }, pages: '1' };
  await pdf('lease.pdf', 'dearer.pdf', { fields: { q0: '950' }, signed: 'take_out' });
  await pdf('dearer.pdf', 'first.pdf', { keep: '1' });
  for (const [from, to] of [
    ['dearer.pdf', 'both.pdf'],
    ['first.pdf', 'both again.pdf'],
  ] as const) {
    const answer = await pdf(from, to, { keep: '1', add });
    assert.equal(outOf(answer).length, 2, notesOf(answer));
    assert.doesNotMatch(await wholeOf(x.bytes(to)), /Robin|\/Ink/);
  }
  // Pages of files that nobody has changed keep theirs, also in one file.
  const free = await pdf('lease.pdf', 'free.pdf', { keep: '2', add });
  assert.match(notesOf(free), /still there/);
  assert.match(await wholeOf(x.bytes('free.pdf')), /Robin/);
  assert.equal((await valuesIn(x.bytes('lease.pdf'))).get('q1'), NAME, 'the original is what it was');
  const read = await x.call(w, 'doc', { op: 'read', source: { path: x.path('both.pdf') }, part: 'text' });
  assert.match(below(read), /950/);
});
