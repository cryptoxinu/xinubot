import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, describe, it } from 'node:test';
import type { FileHandoffCard, JsonObject, Labels } from '@xinu/proto';
import { REQUEST } from '../../src/documents/request.ts';
import { APPS } from '../../src/file-jobs/routes.ts';
import type { Helper } from '../../src/helper/client.ts';
import type { Called } from '../../src/tools/types.ts';
import type { AtWork } from '../support/engine-start.ts';
import { words } from '../support/core-tools.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { blackedOut, line } from './support/desk.ts';
import { type JobLab, answerOf, failedIn, jobLab } from './support/lab.ts';
import { A4, type Dots, type Extra, encrypted, picturePdf, png, textPdf } from './support/pdfs.ts';

const NAME = 'Anna Muster';
const PDF = 'application/pdf';
const BLACKOUT: JsonObject = { kind: 'pdf.redact', targets: [{ text: NAME }] };
const source = (): Promise<Buffer> => textPdf([`Dear ${NAME}`, 'the second page']);
const WHOLE = { left: 0, top: 0, right: 1, bottom: 1 };
/** Where the name stands on the first page of `source`, and that file as the program of the owner gives it back. */
const PLACE = { left: 0.12, top: 0.05, right: 0.25, bottom: 0.09 };
const good = async (extra: Extra = {}): Promise<Buffer> => blackedOut(await source(), { 1: [PLACE] }, extra);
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
      assert.ok(c.wait?.needs === 'question', words(c));
      assert.equal(c.wait.card, x.asked('file_handoff').id);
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
    const done = await givesBack(x, w, c, await good());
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
  it('taken up from two sides at once, it is looked at once, and nothing is cleared under it', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await asksFor(x, w, 'acrobat', BLACKOUT);
    x.replies('file_handoff', {
      ...{ action: 'give_back', blob: await x.sent(await good(), 'application/octet-stream') },
      name: 'done.pdf',
    });
    const call = x.desk.helper.call.bind(x.desk.helper);
    const isAtWork = Promise.withResolvers<void>();
    let looks = 0;
    const held: Helper['call'] = async (method, params) => {
      if (method === 'docs.start') isAtWork.resolve();
      // The second one is slow, and comes to the folder when the first has begun.
      if (method === 'system.session_state' && ++looks === 2) await isAtWork.promise;
      return call(method, params);
    };
    x.desk.helper.call = held;
    const id = String(x.rows()[0]?.['id']);
    await Promise.all([x.jobs.goOn(id), x.jobs.goOn(id)]);
    const done = await x.goOn(w, c);
    assert.deepEqual([answerOf(done)['state'], failedIn(done), looks], ['done', [], 1], words(done));
    assert.equal(cardOf(x).checked, 'passed');
  });
  it('a blacked-out file with something left over stays private, and the card names what failed', async (t) => {
    const REST = 'the rest looks the same';
    const elsewhere = await blackedOut(await textPdf([`Dear ${NAME}`, 'another page']), { 1: [PLACE] });
    for (const [what, bytes, failed] of [
      // Words stand in what a reader gets, and in the bytes.
      [
        'nothing was blacked out',
        Buffer.concat([await source(), Buffer.from('\n')]),
        ['nothing left over', 'nothing beside the pages'],
      ],
      ['in its title', await good({ info: `/Title (${NAME})` }), ['nothing beside the pages']],
      ['with a page less', await textPdf(['Dear reader']), ['page count']],
      ['with another second page', elsewhere, [REST]],
      ['black all over', await blackedOut(await source(), { 1: [WHOLE], 2: [WHOLE] }), [REST]],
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
  it('a marked place has to be black, and what stands under it is not enough', async (t) => {
    const { left, top, right, bottom } = PLACE;
    const options = { kind: 'pdf.redact', targets: [{ page: 1, rect: [left, top, right, bottom] }] };
    const other = { left: 0.5, top: 0.5, right: 0.7, bottom: 0.6 };
    for (const [bytes, failed] of [
      [await good(), []],
      [await blackedOut(await source(), { 1: [other] }), ['every place is black']],
    ] as const) {
      const x = await jobLab(t);
      const w = await x.p.atWork();
      const done = await givesBack(x, w, await asksFor(x, w, 'acrobat', options), bytes);
      assert.deepEqual(failedIn(done), failed, words(done));
      assert.equal(cardOf(x).checked, failed.length === 0 ? 'passed' : 'failed');
    }
  });
  describe('a file in which something may lie under something else never counts as checked', () => {
    const UNDER = 'nothing under something else';
    const light: Dots = { size: A4, wide: 298, high: 421, dots: Buffer.alloc(298 * 421 * 3, 200) };
    const scan = picturePdf([light]);
    const box = '0 0 0 rg 60 700 200 30 re f';
    const back = async (
      t: TestContext,
      bytes: Buffer,
      { of = scan, set }: { of?: Buffer; set?: (x: JobLab) => void } = {},
    ): Promise<[Called, FileHandoffCard, JobLab]> => {
      const x = await jobLab(t);
      set?.(x);
      const w = await x.p.atWork();
      const done = await givesBack(x, w, await asksFor(x, w, 'acrobat', BLACKOUT, { files: [of] }), bytes);
      return [done, cardOf(x), x];
    };
    it('a box over a scan: the name can still be read in the picture', async (t) => {
      const set = (x: JobLab): void => {
        x.desk.words = (file) => (file === 'pictures' ? [line(`Mrs ${NAME}`)] : []);
      };
      const [done, card] = await back(t, picturePdf([light], { steps: box }), { set });
      assert.equal(answerOf(done)['state'], 'declined', words(done));
      assert.deepEqual(failedIn(done), [UNDER, 'the words in its pictures']);
      assert.equal(card.checked, 'failed');
    });
    it('a box over a scan in which nobody reads the name: the file is given on, and the owner is told', async (t) => {
      const [done, card, x] = await back(t, picturePdf([light], { steps: box }));
      assert.equal(answerOf(done)['state'], 'done', words(done));
      assert.deepEqual([card.checked, card.failed], ['none', [UNDER]]);
      assert.match(
        words(done),
        /could not be checked, so the owner has to look at it: nothing under something/,
      );
      assert.equal((answerOf(done)['outputs'] as unknown[]).length, 1);
      assert.deepEqual(x.shown(), []);
    });
    it('the scan as it was blacked out in its own dots passes', async (t) => {
      const [done, card] = await back(t, await blackedOut(scan, { 1: [PLACE] }));
      assert.deepEqual([failedIn(done), card.checked], [[], 'passed'], words(done));
    });
    for (const [what, extra, name] of [
      [
        'layers',
        {
          catalog: '/OCProperties << /OCGs [90 0 R] /D << /OFF [90 0 R] >> >>',
          objects: ['<< /Type /OCG /Name (another) >>'],
        },
        'nothing beside the pages',
      ],
      [
        'a stamp',
        {
          page: '/Annots [90 0 R]',
          objects: ['<< /Type /Annot /Subtype /Square /Rect [60 700 260 730] /IC [0 0 0] >>'],
        },
        'nothing beside the pages',
      ],
    ] as const)
      it(`${what}: it could not be checked`, async (t) => {
        const [done, card] = await back(t, picturePdf([light], extra));
        assert.equal(answerOf(done)['state'], 'done', words(done));
        assert.equal(card.checked, 'none');
        assert.ok(card.failed?.includes(name), JSON.stringify(card.failed));
      });
    it('two pictures on one page: it could not be checked', async (t) => {
      const [done, card] = await back(t, picturePdf([light], { steps: 'q 9 0 0 9 9 9 cm /Im1 Do Q' }));
      assert.equal(answerOf(done)['state'], 'done', words(done));
      assert.deepEqual([card.checked, card.failed], ['none', [UNDER]]);
    });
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
  it('a locked file came back: nobody here can look into it, and the owner is told so', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await asksFor(x, w, 'acrobat', BLACKOUT);
    const done = await givesBack(x, w, c, await encrypted(await good(), 'secret'));
    assert.equal(answerOf(done)['state'], 'done', words(done));
    const { checked, failed } = cardOf(x);
    assert.deepEqual([checked, failed], ['none', ['what is in the file']]);
  });
  it('whatever goes through the bytes of such a file does so in the parser, with its limits', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await asksFor(x, w, 'acrobat', BLACKOUT);
    const asked: string[] = [];
    x.runner.after = () => {
      const folder = x.runner.jobs.at(-1)?.folder ?? '';
      const { work } = JSON.parse(readFileSync(join(folder, REQUEST), 'utf8')) as {
        work: { is: string; change?: { op: string } };
      };
      asked.push(work.is, ...(work.change === undefined ? [] : [work.change.op]));
      return Promise.resolve();
    };
    assert.deepEqual(failedIn(await givesBack(x, w, c, await good())), []);
    for (const one of ['beside', 'laid', 'pictures']) assert.ok(asked.includes(one), asked.join(', '));
  });
  it('a file is what its first bytes say, whatever its name or its app say', async (t) => {
    const images: JsonObject = { kind: 'pdf.to_images', pages: '1', maxEdge: 640 };
    const picture = png(20, 28, [1, 2, 3]);
    const KIND = ['the kind of file'];
    for (const [options, name, bytes, state, failed, as] of [
      [BLACKOUT, 'done', await good(), 'done', [], 'done.pdf'],
      [BLACKOUT, 'done.pdf', picture, 'declined', KIND, undefined],
      [BLACKOUT, 'no ending', Buffer.from('words alone'), 'declined', KIND, undefined],
      [images, 'page.pdf', picture, 'done', [], 'page.png'],
      [images, 'page.png', await textPdf(['a page']), 'done', [], 'page.pdf'],
      [{ kind: 'pdf.to_word' }, 'draft.docx', picture, 'declined', KIND, undefined],
    ] as const) {
      const x = await jobLab(t);
      const w = await x.p.atWork();
      const done = await givesBack(x, w, await asksFor(x, w, 'acrobat', options), bytes, name);
      assert.deepEqual([answerOf(done)['state'], failedIn(done)], [state, failed], `${name}: ${words(done)}`);
      const [output] = (answerOf(done)['outputs'] ?? []) as { name: string }[];
      assert.equal(output?.name, as);
    }
  });
  it('a Mac that no row was tried on, and one without an answer: the file is the owner’s all the same', async (t) => {
    for (const [what, set] of [
      ['another version', undefined],
      [
        'locked for a day',
        (x: JobLab): void => {
          x.desk.locked = true;
          x.p.tx((tx) =>
            tx.prepare("UPDATE file_jobs SET outputs = json_set(outputs, '$.handoff.answeredAt', 1)").run([]),
          );
        },
      ],
    ] as const) {
      const x = await jobLab(t, set === undefined ? { version: '28.0.0' } : {});
      const w = await x.p.atWork();
      const c = await asksFor(x, w, 'acrobat', BLACKOUT);
      const blob = await x.sent(await good(), PDF);
      x.replies('file_handoff', { action: 'give_back', blob, name: 'done.pdf' });
      set?.(x);
      const done = await x.goOn(w, c);
      assert.equal(answerOf(done)['state'], 'done', `${what}: ${words(done)}`);
      assert.equal(cardOf(x).checked, 'none', what);
      assert.match(words(done), /It was not checked: .+ So nobody but the owner has looked at it/);
      const [output] = answerOf(done)['outputs'] as { blob: string }[];
      assert.equal(output?.blob, blob);
    }
  });
  it('without an answer the card takes none any more', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await asksFor(x, w, 'office', { kind: 'pdf.to_word' });
    assert.equal(answerOf(await x.goOn(w, c, 'owner_message'))['state'], 'cancelled');
    assert.equal(x.asked('file_handoff').state, 'superseded');
  });
});
