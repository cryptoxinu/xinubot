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
const cardsIn = ({ d }: World, thread: string): number =>
  d.rows("SELECT 1 FROM cards WHERE thread_id = ? AND kind = 'file'", thread).length;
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
async function isPage({ d }: World, blob: string): Promise<void> {
  const { bytes } = await d.phone.raw('GET', `/blobs/${blob}`);
  const pdf = await openPdf(Buffer.from(bytes));
  assert.deepEqual([pdf.count, (await pdf.unit(0)).text.trim()], [1, SHEETS[1]], 'its file is another one');
}

/** A job on a PDF that is done, and one that was at work when the Mac went off. */
export const fileJobs: Part = {
  ...{ name: 'file jobs', letter: 'e' },
  talk: {
    [TAKES]: [takes('2'), says('Here is the page.')],
    [CUT]: [takes('1'), says('It was cut off. Ask again if you still want it.')],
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
    } finally {
      desk.isStuck = false;
    }
    return { done, job, blob, cut };
  },
  async tries(w, found) {
    const { done, job, blob, cut } = found as Record<'done' | 'job' | 'blob' | 'cut', string>;
    const { d } = w;
    // Told, and not begun again. Nothing came of it, and nothing of it is left.
    const { id, state, outputs, fault } = jobIn(w, cut);
    assert.equal(state, 'failed', 'the job that was cut off is not over');
    assert.match(String(fault), /Nothing was given out/);
    assert.deepEqual((JSON.parse(String(outputs)) as { files: unknown[] }).files, []);
    const run = String(d.rows('SELECT id FROM runs WHERE thread_id = ?', cut)[0]?.['id']);
    assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
    assert.equal(cardsIn(w, cut), 0);
    assert.equal(startsOf(String(id)), 1, 'its work was done again');
    const folder = join(d.root, 'work', 'file-jobs', String(id));
    await until('its folder is gone', () => !existsSync(folder));

    // The other one answers as it did, and its file is shown once.
    asked = job;
    await w.ask(done, AGAIN);
    const answer = new RegExp(`"jobId":"${job}","state":"done",[^{}]*"outputs":\\[\\{"blob":"${blob}"`);
    assert.match(w.shown(), answer, 'the job that was done is forgotten, or its file');
    assert.equal(cardsIn(w, done), 1);
    await isPage(w, blob);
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
    assert.equal(cardsIn(w, done), 1, 'the file that was given out is gone');
    await isPage(w, blob);
    assert.equal(cardsIn(w, cut), 0);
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
