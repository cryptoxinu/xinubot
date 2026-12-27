import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FileHandoffCard, JsonObject, Labels } from '@xinu/proto';
import { library } from '../../src/documents/pdf/library.ts';
import { APPS } from '../../src/file-jobs/routes.ts';
import type { Called } from '../../src/tools/types.ts';
import type { AtWork } from '../support/engine-start.ts';
import { words } from '../support/core-tools.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { type JobLab, answerOf, failedIn, jobLab } from './support/lab.ts';
import { encrypted, textPdf } from './support/pdfs.ts';

const NAME = 'Anna Muster';
const PDF = 'application/pdf';
const BLACKOUT: JsonObject = { kind: 'pdf.redact', targets: [{ text: NAME }] };
const source = (): Promise<Buffer> => textPdf([`Dear ${NAME}`, 'the second page']);
const OF_A_STRANGER: Labels = { ...NO_LABELS, untrusted: true, private: true };

const cardOf = (x: JobLab): FileHandoffCard => {
  const card = x.asked('file_handoff');
  assert.ok(card.kind === 'file_handoff');
  return card.body;
};
/** The owner has named the app. */
async function asksFor(
  x: JobLab,
  w: AtWork,
  app: string,
  options: JsonObject,
  { files, labels = NO_LABELS }: { files?: Buffer[]; labels?: Labels } = {},
): Promise<Called> {
  const inputs: JsonObject[] = [];
  for (const [i, bytes] of (files ?? [await source()]).entries()) {
    const path = `${'ab'[i] ?? 'z'}.pdf`;
    await x.placed(w, path, bytes, { origin: labels.untrusted ? 'untrusted' : 'owner', labels });
    inputs.push({ path });
  }
  return x.call(w, 'file_job', { op: 'start', app, inputs, options });
}
/** As the app sends each file: without its type. */
async function givesBack(x: JobLab, w: AtWork, c: Called, bytes: Buffer, name = 'done.pdf'): Promise<Called> {
  const blob = await x.sent(bytes, 'application/octet-stream');
  x.replies('file_handoff', { action: 'give_back', blob, name });
  return x.goOn(w, c);
}

describe('apps.said', () => {
  for (const { app, why } of APPS)
    it(`${app}: the row that is off says why, the card follows, and nothing ran`, async (t) => {
      const x = await jobLab(t);
      const w = await x.p.atWork();
      const c = await asksFor(x, w, app, BLACKOUT);
      assert.equal(c.wait?.needs, 'question', words(c));
      assert.equal(answerOf(c)['why'], `${why}.`);
      const card = cardOf(x);
      assert.deepEqual([card.why, card.app, card.name, card.opens], [`${why}.`, app, 'a.pdf', true]);
      assert.doesNotMatch(JSON.stringify([card, answerOf(c)]), /Muster/);
      assert.deepEqual([x.desk.calls, x.runner.jobs.length], [[], 0], 'nobody was asked to work on it');
      assert.equal(x.rows()[0]?.['route'], 'owner');
    });
  it('one file at a time, and only an app of the table', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const two = { files: [await source(), await source()] };
    assert.match(words(await asksFor(x, w, 'acrobat', { kind: 'pdf.compare' }, two)), /one file at a time/);
    assert.equal((await asksFor(x, w, 'preview', BLACKOUT)).isError, true);
    assert.deepEqual([x.rows(), x.p.cards('file_handoff')], [[], []]);
  });
});

describe('handoff.return', () => {
  it('a file that came back has the labels of its source, and says who has made it', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await asksFor(x, w, 'acrobat', BLACKOUT, { labels: OF_A_STRANGER });
    assert.equal(cardOf(x).opens, false, 'nothing opens a file of a stranger by itself');
    const done = await givesBack(x, w, c, await textPdf(['Dear reader', 'the second page']));
    const answer = answerOf(done);
    assert.deepEqual([answer['state'], answer['route']], ['done', 'owner'], words(done));
    assert.deepEqual(failedIn(done), []);
    assert.match(words(done), /Made by the owner in Acrobat/);
    assert.deepEqual([done.labels?.untrusted, done.labels?.private, done.origin], [true, true, 'untrusted']);
    const { checked, returned } = cardOf(x);
    assert.deepEqual([checked, returned?.name], ['passed', 'done.pdf']);
    // The card on which it came back shows it, so there is no second one.
    assert.deepEqual(x.shown(), []);
  });
  it('a blacked-out file with something left over stays private, and the card names what failed', async (t) => {
    const l = await library();
    const titled = await l.PDFDocument.load(await textPdf(['Dear reader', 'the second page']));
    titled.setTitle(`Letter to ${NAME}`);
    // Words under a box stand in what a reader gets, and in the bytes.
    const LEFT = ['nothing left over', 'nothing beside the pages'];
    for (const [what, bytes, failed] of [
      ['under a box', await textPdf([`Dear ${NAME}`, 'the second page (seen by me)']), LEFT],
      ['in its title', Buffer.from(await titled.save()), ['nothing beside the pages']],
      ['with a page less', await textPdf(['Dear reader']), ['page count']],
    ] as const) {
      const x = await jobLab(t);
      const w = await x.p.atWork();
      const c = await asksFor(x, w, 'acrobat', BLACKOUT);
      const done = await givesBack(x, w, c, bytes);
      assert.equal(answerOf(done)['state'], 'declined', `${what}: ${words(done)}`);
      assert.deepEqual(failedIn(done), failed, what);
      assert.deepEqual([answerOf(done)['outputs'], done.files ?? []], [undefined, []], what);
      const { checked, failed: named } = cardOf(x);
      assert.deepEqual([checked, named], ['failed', failed], what);
      assert.doesNotMatch(words(done), /Muster/);
    }
  });
  it('a file for which there is no checker is given on, and it is said that nobody has checked it', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await asksFor(x, w, 'acrobat', { kind: 'pdf.compare' });
    assert.equal(c.isError, true, 'a comparison needs two files');
    const images = await asksFor(x, w, 'acrobat', { kind: 'pdf.to_images', pages: '1', maxEdge: 640 });
    const done = await givesBack(x, w, images, await textPdf(['a picture of it']));
    assert.equal(answerOf(done)['state'], 'done', words(done));
    assert.match(words(done), /has no check for such a file/);
    assert.equal(cardOf(x).checked, 'none');
  });
  it('only a file that this device has sent, of a fitting kind and not the source, is taken', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const was = await source();
    await asksFor(x, w, 'acrobat', BLACKOUT, { files: [was] });
    const back = (blob: string, more: JsonObject = {}): void =>
      x.replies('file_handoff', { action: 'give_back', blob, name: 'done.pdf', ...more });
    const other = await x.sent(await textPdf(['of another device']), PDF, 'dev_another');
    assert.throws(() => back(other), { code: 'not_found' });
    assert.throws(() => back('f'.repeat(64)), { code: 'not_found' });
    const text = await x.sent(Buffer.from('words'), 'text/plain');
    assert.throws(() => back(text), { code: 'invalid_argument' });
    const bare = await x.sent(Buffer.from('of no kind'), 'application/octet-stream');
    assert.throws(() => back(bare, { name: 'done.docx' }), { code: 'invalid_argument' });
    const same = await x.sent(was, PDF);
    assert.throws(() => back(same), { code: 'invalid_argument' });
    assert.throws(() => back(same, { more: 1 }), { code: 'invalid_argument' });
    assert.equal(x.asked('file_handoff').state, 'open');
  });
  it('a locked file came back: it is declined or failed, and never given on', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await asksFor(x, w, 'acrobat', BLACKOUT);
    const done = await givesBack(x, w, c, await encrypted(await textPdf(['a', 'b']), 'secret'));
    assert.ok(['failed', 'declined'].includes(answerOf(done)['state'] as string), words(done));
    assert.equal(answerOf(done)['outputs'], undefined);
    assert.notEqual(cardOf(x).checked, 'passed');
  });
  it('without an answer the card takes none any more', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await asksFor(x, w, 'office', { kind: 'pdf.to_word' });
    assert.equal(answerOf(await x.goOn(w, c, 'owner_message'))['state'], 'cancelled');
    assert.equal(x.asked('file_handoff').state, 'superseded');
  });
});
