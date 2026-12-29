import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type PDFDocument, type PDFPage, rgb } from '@cantoo/pdf-lib';
import { makePdf } from '../../src/documents/make/pdf.ts';
import { library, loaded } from '../../src/documents/pdf/library.ts';
import { type Returned, returnedPages, returnedWords } from '../../src/documents/pdf/returned.ts';
import { over } from '../documents/support/hands.ts';
import { scanPdf } from '../file-jobs/support/pdfs.ts';

const WHO = 'For the client';
const offer = (sum = '4800.00 EUR'): Promise<Buffer> =>
  makePdf(
    `# Offer\n\nThe work begins on 1 February 2027.\n\n| What | Amount |\n| --- | --- |\n| Fee | ${sum} |\n\n| ${WHO} |\n| --- |\n| <br><br><br> |\n\nThe law of the place applies.`,
  );
/** Inside the empty box of `offer`, and beside it. */
const [BOX, BESIDE] = [
  [90, 590, 210, 606],
  [90, 300, 210, 330],
] as const;
async function changed(bytes: Buffer, change: (page: PDFPage, pdf: PDFDocument) => void): Promise<Buffer> {
  const pdf = await loaded(await library(), bytes, false);
  change(pdf.getPage(0), pdf);
  return Buffer.from(await pdf.save());
}
const pen =
  ([x = 0, y = 0]: readonly number[]) =>
  (page: PDFPage): void =>
    page.drawSvgPath('M 0 0 C 20 -30 30 20 50 -10 S 80 20 110 -5', { x, y, borderWidth: 1.5 });
const held = async (next: Buffer, old?: Buffer): Promise<Returned> =>
  returnedPages(old ?? (await offer()), next, [WHO]);
const told = ({ changes }: Returned): string => changes.map((c) => c.detail).join('; ');

describe('returned.compare', () => {
  it('a mark in the place to sign, drawn, as a picture or as a stamp, and nothing else has changed', async () => {
    const old = await offer();
    for (const [name, change] of Object.entries({
      drawn: pen(BOX),
      typed: (page: PDFPage) => page.drawText('D. Miller', { x: BOX[0], y: BOX[1], size: 14 }),
      stamp: (_: PDFPage, pdf: PDFDocument) => void over(pdf, 'Stamp', BOX),
    })) {
      const got = await held(await changed(old, change), old);
      assert.deepEqual([got.changes, got.unsure, got.isMarked], [[], [], true], `${name}: ${told(got)}`);
    }
  });
  it('the file as it was given out: nothing has changed, and nobody has written into the place', async () => {
    const got = await held(await offer());
    assert.deepEqual([got.changes, got.unsure, got.isMarked], [[], [], false], told(got));
  });
  it('another sum is named with what stood there', async () => {
    const got = await held(await changed(await offer('9800.00 EUR'), pen(BOX)));
    assert.match(told(got), /4800\.00 EUR.* now says .*9800\.00 EUR/);
  });
  it('a sum that is painted over, with the old words still in the file', async () => {
    const white = await changed(await offer(), (page) => {
      page.drawRectangle({ x: 460, y: 667, width: 66, height: 14, color: rgb(1, 1, 1) });
    });
    const got = await held(white);
    assert.match(told(got), /looks different/);
  });
  it('a mark, a picture or a text at another place is told', async () => {
    const old = await offer();
    const marked = await held(await changed(old, pen(BESIDE)), old);
    assert.match(told(marked), /looks different/);
    const stamped = await held(await changed(old, (_, pdf) => void over(pdf, 'Stamp', BESIDE)), old);
    assert.match(told(stamped), /a stamp was put on it/);
    const typed = await changed(old, (page) => page.drawText('and 500 more', { x: 90, y: 300, size: 11 }));
    assert.match(told(await held(typed, old)), /new: "and 500 more"/);
  });
  it('a pen that runs over the edge of its place hides nothing that stood there', async () => {
    const old = await offer();
    const wide = await changed(old, pen([90, 612, 210, 630]));
    assert.deepEqual((await held(wide, old)).changes, [], 'a stroke over the edge');
    const bar = await changed(old, (page) =>
      page.drawRectangle({ x: 70, y: 630, width: 80, height: 14, color: rgb(1, 1, 1) }),
    );
    assert.match(told(await held(bar, old)), /looks different/, 'the words over the place are gone');
  });
  it('a page more, a page less, and a scan that nobody can read', async () => {
    const old = await offer();
    const more = await changed(old, (_, pdf) => void pdf.addPage());
    assert.match(told(await held(more, old)), /1 more page/);
    assert.match(told(await held(old, more)), /1 page is missing/);
    const scan = await held(await scanPdf([1]), old);
    assert.equal(scan.changes.length + scan.unsure.length > 0, true);
  });
  it('a Word file that comes back is held by its words', () => {
    const was = ['Dear Dana,\nthe fee is 4800 EUR.', 'Yours'];
    assert.deepEqual(returnedWords(was, ['Dear Dana, the fee is 4800 EUR. Yours']).changes, []);
    const { changes } = returnedWords(was, ['Dear Dana, the fee is 9800 EUR. Yours']);
    assert.deepEqual(changes, [{ detail: 'gone: "4800"' }, { detail: 'new: "9800"' }]);
  });
});
