import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from '@cantoo/pdf-lib';
import type { FieldValues } from '../../src/documents/pdf/change.ts';
import { checkFilled } from '../../src/documents/pdf/compare.ts';
import { valuesIn } from '../../src/documents/pdf/read.ts';
import { type Change, carryOut } from '../../src/documents/work.ts';
import { oneSheet } from '../fixtures/workbooks/book.ts';
import { makeWord, para } from '../fixtures/workbooks/docs.ts';
import { JPEG } from '../compose/support/lab.ts';
import { png } from '../file-jobs/support/pdfs.ts';
import { words } from '../support/core-tools.ts';
import { TODAY, readFile, refuses, tagOf } from './support/books.ts';
import { digest, editTools, made } from './support/edits.ts';
import { asks, carried, wholeOf } from './support/hands.ts';
import { keepToLookAt } from './support/made.ts';
import { changed } from './support/signed-office.ts';

/*
 * R-710: the owner's name, their initials, the day, or the picture of their signature goes where a file asks for it, by
 * their order. Without the order everything is as it was.
 */

const NAME = 'Robin Example';
const signs = (fields: FieldValues, picture?: string): Change => ({
  ...{ op: 'fill', fields, signs: true },
  ...(picture === undefined ? {} : { picture }),
});
const LEASE = ['Rent', 'Signature of tenant', 'Date of signature', 'Initials'];
/** A field that is made for a signature with a key, as many programs put it into a contract. */
const withPlace =
  (turned?: number) =>
  (pdf: PDFDocument): void => {
    const { context } = pdf;
    const ref = context.register(
      context.obj({
        ...{ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of('sign'), F: 4 },
        ...{ Rect: [50, 200, 250, 240], P: pdf.getPage(0).ref },
        ...(turned === undefined ? {} : { MK: { R: turned } }),
      }),
    );
    pdf.getPage(0).node.addAnnot(ref);
    pdf.getForm().acroForm.addField(ref);
  };
const RED = png(300, 100, [200, 10, 10]);

describe('signs.order.pdf', () => {
  it('the name, the day and the initials go into their fields, and nobody says that nothing was signed', async () => {
    const old = await asks(LEASE);
    const fields = { q0: '900', q1: NAME, q2: '2026-12-28', q3: 'RE' };
    const { next, answer } = await carried(old, signs(fields));
    keepToLookAt('signed-by-order.pdf', next);
    const now = await valuesIn(next);
    assert.deepEqual(
      ['q0', 'q1', 'q2', 'q3'].map((n) => now.get(n)),
      Object.values(fields),
    );
    assert.doesNotMatch(JSON.stringify(answer['notes']), /Nothing was signed/);
    // Without the order the same is refused, and the answer says what would do it.
    await refuses(carried(old, { op: 'fill', fields }), /call again with `signs`: true/, 'needs_app');
    await refuses(checkFilled(old, next, fields), /only the owner fills in/, 'tool_failed');
  });
  it('a form that somebody has signed before is signed anew in the copy without the old name', async () => {
    const old = await asks(LEASE, { q1: 'Anna Muster' });
    await refuses(carried(old, signs({ q1: NAME })), /This file is signed/, 'conflict');
    const { next } = await carried(old, { ...signs({ q1: NAME }), onSigned: 'take_out' } as Change);
    assert.equal((await valuesIn(next)).get('q1'), NAME);
    assert.ok(!(await wholeOf(next)).includes('Anna Muster'));
  });
  for (const turned of [undefined, 90, 270])
    it(`a field for a signature shows the name, turned by ${turned ?? 0}`, async () => {
      const old = await asks(['Rent'], {}, withPlace(turned));
      const { next } = await carried(old, signs({ q0: '900', sign: NAME }));
      keepToLookAt(`signed-place-${turned ?? 0}.pdf`, next);
      const signing = {};
      await checkFilled(old, next, { q0: '900', sign: NAME }, {}, undefined, signing);
      await refuses(
        checkFilled(old, next, { q0: '900', sign: 'Anna Muster' }, {}, undefined, signing),
        /does not show what was given/,
        'tool_failed',
      );
      await refuses(checkFilled(old, next, { q0: '900', sign: NAME }), /without an order/, 'tool_failed');
    });
  it('the picture of their signature goes into its field, that very picture and no other', async () => {
    const old = await asks(LEASE, {}, withPlace());
    for (const field of ['q1', 'sign']) {
      const { next } = await carried(old, signs({ q0: '900' }, field), RED);
      keepToLookAt(`signed-picture-${field}.pdf`, next);
      const check = (bytes: Buffer, at: string): Promise<unknown> =>
        checkFilled(old, next, { q0: '900' }, {}, undefined, { picture: { field: at, bytes } });
      await check(RED, field);
      await refuses(
        check(png(300, 100, [10, 10, 200]), field),
        /does not show what was given/,
        'tool_failed',
      );
      await refuses(check(RED, field === 'q1' ? 'q3' : 'q1'), /does not show|has changed/, 'tool_failed');
    }
    await refuses(carried(old, signs({}, 'q1'), Buffer.from('GIF89a')), /PNG or a JPEG/, 'invalid_argument');
  });
  it('a photo of it stands upright, and says nothing of the place where it was taken', async () => {
    const tiff = Buffer.alloc(8 + 2 + 12);
    tiff.write('II*\0', 'latin1');
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(1, 8);
    for (const [at, n] of [
      [10, 274],
      [12, 3],
      [14, 1],
      [18, 6],
    ] as const)
      tiff.writeUInt16LE(n, at);
    const notes = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff, Buffer.from('taken at home')]);
    const head = Buffer.from([0xff, 0xe1, 0, notes.length + 2]);
    const photo = Buffer.concat([JPEG.subarray(0, 2), head, notes, JPEG.subarray(2)]);
    const old = await asks(LEASE, {}, withPlace());
    const { next } = await carried(old, signs({}, 'sign'), photo);
    assert.ok(!next.includes('taken at home'));
    assert.ok(next.includes(JPEG), 'the picture itself is as it was');
    // 400 by 300 turned by a quarter: 30 wide and 40 high in a place of 200 by 40.
    const [widget] = (await PDFDocument.load(next)).getForm().getField('sign').acroField.getWidgets();
    const look = widget?.dict.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'));
    assert.ok(look instanceof PDFRawStream);
    const steps = Buffer.from(decodePDFRawStream(look).decode()).toString('latin1');
    assert.equal(steps, 'q 0 -40 30 0 85 40 cm /Im0 Do Q');
  });
});

test('signs.order.office: a name goes onto its line in a Word file and into its cell, and a new letter may be signed', async () => {
  const letter = makeWord({ body: ['Lease', 'Signature: ________'].map((p) => para(p)).join('') });
  const text: Change = {
    ...{ op: 'text', change: { edits: [{ find: '________', replace: NAME }] } },
    ...{ isUntracked: false, signs: true },
  };
  const { made: signed } = await changed(letter, text);
  assert.match((await readFile(signed, { part: 'text' })).text ?? '', /Signature: Robin Example/);
  const { made: sheet } = await changed(oneSheet([['Signature', '']]), {
    ...{ op: 'cells', formulasAsText: false, signs: true },
    changes: [{ op: 'set', sheet: 'Data', cells: [{ ref: 'B1', value: NAME }] }],
  });
  assert.ok(sheet.length > 0);
  const make = async (more: { signs?: true }): Promise<void> => {
    const change: Change = {
      ...{ op: 'make', isUntrusted: false, ...more },
      file: { kind: 'docx', markdown: `# Lease\n\nSignature: ${NAME}` },
    };
    const done = await carryOut({ files: {}, today: TODAY, work: { is: 'write', change } }, () =>
      Buffer.alloc(0),
    );
    const next = done.made ?? assert.fail('no file');
    const files = { next: { name: 'new.docx', tag: tagOf(next) } };
    await carryOut(
      { files, today: TODAY, work: { is: 'check', change }, stated: { manifest: [] } },
      () => next,
    );
  };
  await make({ signs: true });
  await refuses(make({}), /call again with `signs`: true/, 'needs_app');
});

test('signs.order.asked: with a message of the owner it is done at once, and a run without one asks them', async (t) => {
  const x = await editTools(t);
  x.put('papers/lease.pdf', await asks(LEASE));
  x.put('papers/signature.png', RED);
  const sign = async (to: string, more: object): ReturnType<typeof x.call> => {
    const w = await x.p.atWork();
    await x.call(w, 'doc', { op: 'read', source: { path: x.path('lease.pdf') }, part: 'form' });
    return x.call(w, 'doc', {
      ...{ op: 'pdf', source: { path: x.path('lease.pdf') }, to: x.path(to), ...more },
    });
  };
  const signature = { source: { path: x.path('signature.png') }, field: 'q1' };
  const c = await sign('lease signed.pdf', { fields: { q0: '900', q2: '2026-12-28' }, signature });
  assert.equal(c.wait, undefined, words(c));
  assert.equal(made(c)['state'], 'done');
  assert.equal(made(c)['tag'], digest(x.bytes('lease signed.pdf')));
  x.p.tx((tx) => tx.prepare("UPDATE devices SET kind = 'cli'").run([]));
  const asked = await sign('lease again.pdf', { fields: { q1: NAME }, signs: true });
  assert.equal(asked.wait?.needs, 'approval', words(asked));
  assert.deepEqual(x.names(), ['lease signed.pdf', 'lease.pdf', 'signature.png']);
});
