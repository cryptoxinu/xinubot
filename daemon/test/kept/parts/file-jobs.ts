import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { openPdf } from '../../../src/documents/pdf/read.ts';
import { pathIn, sends } from '../../documents/support/talk.ts';
import { Desk } from '../../file-jobs/support/desk.ts';
import { makePdf } from '../../fixtures/workbooks/docs.ts';
import { until } from '../../support/model-lab.ts';
import type { Seen, Turn } from '../../support/scripted-provider/script.ts';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

/** The part of Xinu Host that draws and reads the pages, played. */
export const desk = new Desk();
const SHEETS = ['The first sheet of the garden plan.', 'The second sheet of the garden plan.'];
const PLAN = makePdf(SHEETS.map((text) => [[50, 800, text]]));
const [TAKES, CUT, AGAIN] = [
  'Give me the second page of this alone.',
  'Give me the first page of this alone.',
  'Is that page still there?',
];
const takes =
  (pages: string) =>
  (seen: Seen): Turn =>
    finds('file_job', 'start', {
      inputs: [{ path: pathIn(JSON.stringify(seen.blocks)) }],
      options: { kind: 'pdf.pages', take: [{ input: 1, pages }] },
    });
/** The job that is asked for again. */
let asked = '';

const jobIn = ({ d }: World, thread: string): Record<string, unknown> => {
  const [row, ...more] = d.rows('SELECT * FROM file_jobs WHERE thread_id = ?', thread);
  assert.deepEqual(more, [], 'a job was begun again');
  return row ?? assert.fail('the job is gone');
};
const cardsIn = ({ d }: World, thread: string) =>
  d.rows("SELECT id, body ->> '$.blob' AS blob FROM cards WHERE thread_id = ? AND kind = 'file'", thread);
const startsOf = (id: string): number =>
  desk.of('docs.start').filter((c) => (c.params as { jobId: string }).jobId === id).length;
/** The owner asks for the second page, and gets it. */
async function takesPage(w: World): Promise<Record<'thread' | 'job' | 'blob', string>> {
  const { d } = w;
  const thread = await w.thread();
  const run = await sends(d.phone, thread, TAKES, 'plan.pdf', PLAN);
  assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
  const { id: job, state, outputs, checks } = jobIn(w, thread);
  assert.equal(state, 'done', String(checks));
  const { files } = JSON.parse(String(outputs)) as { files: { blob: string }[] };
  return { thread, job: String(job), blob: files[0]?.blob ?? '' };
}
/** Read the only file that reached the owner, also on the way back when there is no job row. */
async function pageOnCard(w: World, thread: string, page: 1 | 2): Promise<{ card: string; blob: string }> {
  const cards = cardsIn(w, thread);
  assert.equal(cards.length, 1, 'the owner should have one file');
  const blob = String(cards[0]?.['blob']);
  const { bytes } = await w.d.phone.raw('GET', `/blobs/${blob}`);
  const pdf = await openPdf(Buffer.from(bytes));
  assert.deepEqual(
    [pdf.count, (await pdf.unit(0)).text.trim()],
    [1, SHEETS[page - 1]],
    'its file is another one',
  );
  return { card: String(cards[0]?.['id']), blob };
}

/** A job on a PDF that is done, and one that was at work when the Mac went off. */
export const fileJobs: Part = {
  ...{ name: 'file jobs', letter: 'e' },
  talk: {
    [TAKES]: [takes('2'), says('Here is the page.')],
    [CUT]: [takes('1'), says('I asked for the first page.')],
    [AGAIN]: [() => finds('file_job', 'status', { jobId: asked }), says('It is.')],
  },
  async put(w) {
    const { d } = w;
    const { thread: done, job, blob } = await takesPage(w);
    const cut = await w.thread();

    desk.isStuck = true;
    try {
      await sends(d.phone, cut, CUT, 'plan.pdf', PLAN);
      const isAtWork = (): boolean =>
        d
          .rows('SELECT id FROM file_jobs WHERE thread_id = ?', cut)
          .some((r) => startsOf(String(r['id'])) > 0);
      await until('the second job is at work', isAtWork);
      assert.equal(jobIn(w, cut)['state'], 'running');
      assert.deepEqual(cardsIn(w, cut), []);
    } finally {
      desk.isStuck = false;
    }
    return { done, job, blob, cut };
  },
  async tries(w, found) {
    const { done, job, blob, cut } = found as Record<'done' | 'job' | 'blob' | 'cut', string>;
    const { d } = w;
    // The helper starts its steps anew. The job finishes once and gives out just the page that was asked for.
    await until('the interrupted job ends', () => jobIn(w, cut)['ended_at'] !== null);
    const { id, state, fault, run_id: run } = jobIn(w, cut);
    assert.equal(state, 'done', String(fault));
    assert.equal(await d.settled(String(run)), 'succeeded', d.lines.slice(-8).join(''));
    const changes = d.rows(
      `SELECT payload ->> '$.jobId' AS job, payload ->> '$.state' AS state FROM events
       WHERE thread_id = ? AND type = 'filejob.changed'`,
      cut,
    );
    assert.deepEqual([...new Set(changes.map((e) => e['job']))], [id]);
    assert.equal(changes.filter((e) => e['state'] === 'done').length, 1);
    const page = await pageOnCard(w, cut, 1);
    const { files } = JSON.parse(String(jobIn(w, cut)['outputs'])) as {
      files: { card: string; blob: string }[];
    };
    assert.deepEqual(
      files.map(({ card, blob }) => ({ card, blob })),
      [page],
    );
    const folder = join(d.root, 'work', 'file-jobs', String(id));
    await until('its folder is gone', () => !existsSync(folder));

    // The other one answers as it did, and its file is shown once.
    asked = job;
    await w.ask(done, AGAIN);
    const answer = new RegExp(`"jobId":"${job}","state":"done",[^{}]*"outputs":\\[\\{"blob":"${blob}"`);
    assert.match(w.shown(), answer, 'the job that was done is forgotten, or its file');
    assert.equal((await pageOnCard(w, done, 2)).blob, blob);
  },
  async between(w) {
    const { thread, job } = await takesPage(w);
    return { thread, job, starts: startsOf(job) };
  },
  /** No copy has the rows of the jobs, and what came of one lies with its card. */
  async returns(w, found, way) {
    // The backup was made before them.
    if (way === 'set') return;
    const { done, blob, cut } = found as Record<'done' | 'blob' | 'cut', string>;
    assert.equal((await pageOnCard(w, done, 2)).blob, blob);
    await pageOnCard(w, cut, 1);
    assert.deepEqual(w.d.rows('SELECT id FROM file_jobs'), [], 'a job was begun again');
    // One of the later build is gone with its talk, and is not done a second time.
    const { thread, job, starts } = (found['between'] ?? {}) as JsonObject;
    if (thread !== undefined) {
      assert.deepEqual(w.d.rows('SELECT id FROM threads WHERE id = ?', thread as string), []);
      // Each step of a job begins by itself, and another process knows of none.
      assert.ok(startsOf(job as string) <= Number(starts), 'its work was done again');
    }
    const folder = join(w.d.root, 'work', 'file-jobs');
    await until(
      'what lay there for the jobs is gone',
      () => !existsSync(folder) || readdirSync(folder).length === 0,
    );
  },
};
