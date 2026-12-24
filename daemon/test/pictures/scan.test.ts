import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { calls, seen, then } from '../documents/support/talk.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import type { Shown } from './support/eyes.ts';
import { copied } from './support/eyes.ts';
import { type PictureTest, SEER, answers, pictureDaemon, saidIn, seenEnd } from './support/whole.ts';

const inFile = (all: string): string => /in\/[\w.-]+\.pdf/.exec(all)?.[0] ?? '';
const look = (more: { page?: number; question?: string } = {}): Turn =>
  then((all) => calls('look', { op: 'at', file: inFile(all), ...more }));
const finds = (query: string): Turn =>
  then((all) => calls('doc', { op: 'read', source: { path: inFile(all) }, query }));
/** A scan has pages without a word of their own. */
const scanOf = (pages: number): Buffer => makePdf(Array.from({ length: pages }, () => []));
const words = (n: number): Shown => ({ text: `This is page ${n} of the lease, clause ${n * 7}.` });

async function lab(
  t: TestContext,
  pages: Shown[],
  turns: Turn[],
  o: Parameters<typeof pictureDaemon>[2] = {},
) {
  const d = await pictureDaemon(t, turns, o);
  const bytes = scanOf(pages.length);
  return { d, bytes, blob: d.eyes.knows(bytes, pages) };
}
const result = (d: PictureTest, n: number): string => saidIn(d.script.seen[n]).replaceAll('\\', '');

test('scan.sixty: sixty pages are read by code, only the empty ones go to a model, and `doc` finds the text', async (t) => {
  const pages = Array.from({ length: 60 }, (_, i) => ([6, 19, 40].includes(i) ? {} : words(i + 1)));
  const { d, bytes, blob } = await lab(t, pages, [
    look(),
    answers('Picture 1: a stamp of the town\nPicture 2: empty\nPicture 3: a signature'),
    finds('clause 350'),
    answers('Clause 350 is on page 50.'),
  ]);
  await d.shows(await d.thread(), 'Where is clause 350?', { bytes, name: 'lease.pdf' });
  assert.equal(d.eyes.calls.filter((c) => c.startsWith('text')).length, 60);
  assert.deepEqual(d.pixels(), [[], [7, 20, 41].map((p) => copied(blob, p)), [], []]);
  const told = result(d, 2);
  assert.match(told, /"pages":60,"read":"1 to 6, 8 to 19, 21 to 40, 42 to 60","looked":"7, 20, 41"/);
  assert.doesNotMatch(told, /"unread"/);
  assert.match(result(d, 3), /page 50 of the lease, clause 350/);
  // What a model has read is found as well.
  assert.equal(d.index.find('a stamp of the town', { space: 'personal', thread: 'any' }).length, 1);
});

test('scan.empty: pages that nobody can read are named with the reason, and the others are there', async (t) => {
  const { d, bytes } = await lab(
    t,
    [words(1), {}, { error: 'invalid_file' }, words(4)],
    [look(), answers('Pages 2 and 3 stayed unread.')],
    { blind: true },
  );
  await d.shows(await d.thread(), 'Read it', { bytes, name: 'lease.pdf' });
  const told = result(d, 1);
  assert.match(told, /"read":"1, 4","unread":\[\{/);
  assert.match(told, /\{"pages":"3","why":"they are damaged"\}/);
  assert.match(told, /\{"pages":"2","why":"none of the models here that can see pictures is available"\}/);
  assert.deepEqual(d.pixels().flat(), []);
});

test('scan.page: one page is looked at with a question, by a model that sees', async (t) => {
  const { d, bytes, blob } = await lab(
    t,
    [words(1), { text: 'Total' }],
    [
      look({ page: 2, question: 'What is the total?' }),
      answers('412.80', 'eyes'),
      look({ page: 9 }),
      answers('412.80'),
    ],
    { blind: true, signIns: [SEER] },
  );
  await d.shows(await d.thread(), 'What is the total on page 2?', { bytes, name: 'bill.pdf' });
  assert.deepEqual(d.pixels(), [[], [copied(blob, 2)], [], []]);
  assert.match(result(d, 2), /"text":"412\.80","readBy":"eyes\/seer","note":false/);
  // The bot has put the question, so the answer is not the text of the page for `doc`.
  assert.equal(d.rows('SELECT description FROM picture_refs WHERE page = 2')[0]?.['description'], null);
  assert.match(result(d, 3), /the file has 2 pages|not_found|invalid_file/);
});

test(
  'scan.kill: after a crash in the middle the pages that were read are not read again',
  ON_MAC,
  async (t) => {
    const pages = Array.from({ length: 25 }, (_, i) => words(i + 1));
    const { d, bytes } = await lab(t, pages, [look(), look(), answers('Done.')]);
    const thread = await d.thread();
    const reached = Promise.withResolvers<void>();
    let isFirst = true;
    d.eyes.before = async ({ page }) => {
      if (!isFirst || page !== 14) return;
      reached.resolve();
      await new Promise(() => undefined);
    };
    await d.phone.snapshot();
    d.phone.drop();
    const first = await d.asProcess();
    const run = await d.sends(thread, 'Read it', { bytes, name: 'lease.pdf' });
    await reached.promise;
    first.child.kill('SIGKILL');
    await first.ended;
    isFirst = false;
    d.phone.drop();
    const second = await d.asProcess();
    assert.equal(await seenEnd(d, run), 'succeeded', second.lines().slice(-8).join('\n'));
    await second.helper.call('daemon.shutdown', {});
    await second.ended;
    assert.equal(d.eyes.calls.length, 26, 'page 14 alone was begun twice');
    assert.match(seen(), /"read":"1 to 25"/);
  },
);
