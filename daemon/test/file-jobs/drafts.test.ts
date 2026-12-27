import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { numbersIn, pagesWithout } from '../../src/file-jobs/checks/numbers.ts';
import { partsOf, toWord } from '../../src/file-jobs/kinds/to-word.ts';
import { words } from '../support/core-tools.ts';
import { answerOf, failedIn, jobLab } from './support/lab.ts';
import { scanPdf, textPdf } from './support/pdfs.ts';

const NOTE = 'Draft: layout not kept';
const PAGES = ['Invoice 2041\nHours 12\nRate 85.50', 'Total 1026.00\nPaid 2026-11-30 *not* [yet]'];

describe('draft.never_finished', () => {
  for (const [kind, ending] of [
    ['pdf.to_word', 'docx'],
    ['pdf.to_workbook', 'xlsx'],
  ] as const)
    it(`${kind}: the file is called a draft by its name, on its card, in the answer and when it is saved`, async (t) => {
      const x = await jobLab(t);
      const w = await x.p.atWork();
      await x.addFolder(x.owner, 'write');
      const c = await x.job(w, [await textPdf(PAGES)], { kind });
      const answer = answerOf(c);
      assert.deepEqual([answer['state'], answer['draft']], ['done', true], words(c));
      assert.deepEqual(failedIn(c), []);
      const [card] = x.p.cards('file');
      assert.deepEqual([card?.body['name'], card?.body['note']], [`a (draft).${ending}`, NOTE]);
      assert.match(words(c), /the owner has to look it over before anybody else gets it/);
      const to = join(x.owner, `letter.${ending}`);
      const asked = await x.call(w, 'file_job', { op: 'save', jobId: answer['jobId'] ?? '', to });
      assert.ok(asked.wait !== undefined, words(asked));
      const shown = JSON.stringify(x.p.cards('approval').at(-1)?.body);
      assert.match(shown, /A draft: its layout was not kept/);
    });
  it('a draft that lacks a number of a page is not given out', async (t) => {
    const x = await jobLab(t, {
      kinds: {
        'pdf.to_word': (job) =>
          toWord({
            ...job,
            build: (file) =>
              job.build(
                file.kind === 'docx' && 'markdown' in file
                  ? { ...file, markdown: String(file.markdown).replace('12', '21') }
                  : file,
              ),
          }),
      },
    });
    const w = await x.p.atWork();
    const before = x.blobs();
    const c = await x.job(w, [await textPdf(PAGES)], { kind: 'pdf.to_word' });
    assert.equal(answerOf(c)['state'], 'declined', words(c));
    assert.deepEqual(failedIn(c), ['every number in its order']);
    assert.match(words(c), /page 1 lost a number/);
    assert.deepEqual([x.blobs(), x.shown()], [before, []]);
  });
  it('a scan has no words to take, and the bot hears what to do first', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await x.job(w, [await scanPdf([1, 2])], { kind: 'pdf.to_word' } satisfies JsonObject);
    assert.equal(answerOf(c)['code'], 'not_found', words(c));
    assert.match(words(c), /pdf\.ocr/);
  });
});

describe('the numbers of a draft', () => {
  it('are read with the marks between their figures', () => {
    assert.deepEqual(numbersIn('On 30.11.2026 at 9:15, 1,204.50 for 3 x 7'), [
      ...['30.11.2026', '9:15', '1,204.50', '3', '7'],
    ]);
  });
  it('count as lost when one is missing, changed, or stands before one that was in front of it', () => {
    const pages = ['a 1 b 2', 'c 3', 'd 1204.5'];
    assert.deepEqual(pagesWithout(pages, 'a 1 b 2 c 3 d 1,204.5'), []);
    assert.deepEqual(pagesWithout(pages, 'a 1 c 3 d 1204.5'), [1]);
    assert.deepEqual(pagesWithout(pages, 'a 2 b 1 c 3 d 1204.5'), [1]);
    assert.deepEqual(pagesWithout(pages, 'a 1 b 2 c 3 d 12045'), [3]);
  });
});

it('lines with the same number of wide gaps are one table, and one line with a gap is none', () => {
  assert.deepEqual(partsOf('Title\nItem\tPrice\nChair\t40\n\nplain\tonly'), [
    { rows: [['Title']], isTable: false },
    {
      rows: [
        ['Item', 'Price'],
        ['Chair', '40'],
        ['plain', 'only'],
      ],
      isTable: true,
    },
  ]);
  assert.deepEqual(partsOf('Left\tright\nafter'), [
    { rows: [['Left', 'right']], isTable: false },
    { rows: [['after']], isTable: false },
  ]);
});
