import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { type TestContext, describe, it, test } from 'node:test';
import type { JsonObject, RedactReviewCard } from '@xinu/proto';
import { library } from '../../src/documents/pdf/library.ts';
import { openPdf } from '../../src/documents/pdf/read.ts';
import { census } from '../../src/file-jobs/checks/census.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { signedForm, signer } from '../documents/support/signed.ts';
import type { AtWork } from '../support/engine-start.ts';
import { words } from '../support/core-tools.ts';
import { until } from '../support/model-lab.ts';
import type { Helper } from '../../src/helper/client.ts';
import { closeQuestions } from '../../src/tools/cards/ask-owner.ts';
import type { Called } from '../../src/tools/types.ts';
import { blackedOut, line } from './support/desk.ts';
import { type JobLab, answerOf, failedIn, jobLab } from './support/lab.ts';
import { A4, type Extra, made, scanPdf, textPdf } from './support/pdfs.ts';
import { watchTimers } from './support/timers.ts';

const NAME = 'Anna Muster';
const GONE = (...targets: JsonObject[]): JsonObject => ({ kind: 'pdf.redact', targets });
const letter = (): Promise<Buffer> =>
  textPdf([`Dear ${NAME},\nthe rent is 900 euros`, 'Nothing about anybody', 'Signed: Muster, Anna']);

const listOf = (x: JobLab, jobId?: string): RedactReviewCard => {
  const card = x.asked('redact_review', jobId);
  assert.ok(card.kind === 'redact_review');
  return card.body;
};
const opsOf = (x: JobLab): string[] => x.desk.of('docs.start').map((s) => (s.params as { op: string }).op);
const stateOf = (x: JobLab): unknown => x.rows().at(-1)?.['state'];
/** Asks for it, until the owner has the list. */
async function listed(
  x: JobLab,
  w: AtWork,
  file: Buffer,
  options: JsonObject = GONE({ text: NAME }),
): Promise<Called> {
  const c = await x.job(w, [file], options);
  assert.equal(c.wait?.needs, 'question', words(c));
  assert.equal(stateOf(x), 'review');
  return c;
}
/** "These are all", and what the bot hears then. */
function agreed(x: JobLab, w: AtWork, c: Called): Promise<Called> {
  x.replies('redact_review', { action: 'all', digest: listOf(x).digest });
  return x.goOn(w, c);
}
/** No new file is anywhere: not in the store, on no card, and in no folder. */
function nothingMade(x: JobLab, before: number): void {
  assert.equal(x.blobs(), before, 'a file is in the store');
  assert.deepEqual(x.shown(), []);
  assert.deepEqual(readdirSync(join(x.desk.root, 'work/file-jobs')), []);
  assert.deepEqual((JSON.parse(String(x.rows().at(-1)?.['outputs'])) as { files: unknown[] }).files, []);
}

test('a name is blacked out where the owner has seen it, and the bot hears no word of it', async (t) => {
  const x = await jobLab(t);
  const w = await x.p.atWork();
  const c = await listed(x, w, await letter());
  const list = listOf(x);
  assert.deepEqual(
    list.places.map((p) => [p.page, p.by]),
    [
      [1, 'text'],
      [3, 'text'],
    ],
  );
  assert.equal(list.pages.length, 3);
  assert.deepEqual(answerOf(c)['found'], { places: 2, pages: 3 });
  assert.doesNotMatch(words(c), /Muster/);
  const done = await agreed(x, w, c);
  assert.equal(answerOf(done)['state'], 'done', words(done));
  assert.deepEqual(failedIn(done), []);
  assert.doesNotMatch(words(done), /Muster/);
  assert.match(words(done), /can no longer be selected or searched/);
  assert.match(words(done), /What was visible of them on a page still is, unless it was blacked out/);
  const [file, ...more] = x.shown();
  assert.deepEqual(more, []);
  const made = await openPdf(await x.bytes(file?.blob ?? ''));
  assert.equal(made.count, 3);
  for (let i = 0; i < made.count; i++) assert.equal((await made.unit(i)).text.trim(), '');
  // What had to go stands in no row of the job, and its folder is gone.
  assert.doesNotMatch(JSON.stringify(x.rows()), /Muster/);
  assert.deepEqual(readdirSync(join(x.desk.root, 'work/file-jobs')), []);
});

test('a name in a picture is found by what can be read off it, and a page that nobody can place is told', async (t) => {
  const x = await jobLab(t);
  x.desk.words = (file, page) => (file === 'input-1' && page === 1 ? [line(`Mrs ${NAME}`)] : []);
  x.desk.notes = (file, page) => (file === 'input-1' && page === 2 ? [NAME] : []);
  await listed(x, await x.p.atWork(), await scanPdf([10, 20]));
  const { places, look } = listOf(x);
  assert.deepEqual(
    places.map((p) => [p.page, p.by]),
    [[1, 'picture']],
  );
  assert.deepEqual(look, [2], 'a note of the file holds it, and no reader says where');
});

test('with words behind it, they are read off the painted pages alone', async (t) => {
  const x = await jobLab(t);
  x.desk.words = (file, page) => (file === 'painted' && page === 1 ? [line('the rent is 900 euros')] : []);
  const w = await x.p.atWork();
  const c = await listed(x, w, await letter(), { ...GONE({ text: NAME }), searchable: true });
  const done = await agreed(x, w, c);
  assert.equal(answerOf(done)['state'], 'done', words(done));
  const made = await openPdf(await x.bytes(x.shown()[0]?.blob ?? ''));
  assert.match((await made.unit(0)).text, /the rent is 900 euros/);
});

describe('redact.residues: what is left over anywhere keeps the file in', () => {
  const NEW = 'only new pages';
  interface Plant {
    extra?: Extra;
    set?: (x: JobLab) => void;
    fails: string;
  }
  /** Changes a file right after the step that has made it. */
  const changes =
    (op: string, change: (folder: string) => void) =>
    (x: JobLab): void => {
      x.desk.after = (ask, folder) => (ask.op === op ? change(folder) : undefined);
    };
  const plants: Record<string, Plant> = {
    'the name as text under the box': {
      extra: { steps: `BT 3 Tr 60 700 Td (${NAME}) Tj ET` },
      fails: NEW,
    },
    'the name in a comment': {
      extra: {
        page: '/Annots [90 0 R]',
        objects: [`<< /Type /Annot /Subtype /Text /Rect [0 0 9 9] /Contents (${NAME}) >>`],
      },
      fails: NEW,
    },
    'the name in the information of the file': { extra: { info: `/Title (${NAME})` }, fails: NEW },
    'an attachment': {
      extra: {
        catalog: '/Names << /EmbeddedFiles << /Names [(list.txt) 90 0 R] >> >>',
        objects: ['<< /Type /Filespec /F (list.txt) >>'],
      },
      fails: NEW,
    },
    'a hidden layer': {
      extra: {
        catalog: '/OCProperties << /OCGs [90 0 R] /D << /OFF [90 0 R] >> >>',
        objects: [`<< /Type /OCG /Name (${NAME}) >>`],
      },
      fails: NEW,
    },
    'an earlier state of the file': {
      set: changes('rebuild', (folder) => {
        const path = join(folder, 'rebuilt.pdf');
        const was = readFileSync(path);
        const [, start = '0'] = /startxref\n(\d+)/.exec(was.toString('latin1')) ?? [];
        const again = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
        const table = `xref\n1 1\n${String(was.length).padStart(10, '0')} 00000 n \n`;
        const end = `trailer\n<< /Size 91 /Root 1 0 R /Info 3 0 R /Prev ${start} >>\nstartxref\n${was.length + again.length}\n%%EOF\n`;
        writeFileSync(path, Buffer.concat([was, Buffer.from(again + table + end, 'latin1')]));
      }),
      fails: NEW,
    },
    'the name behind the dots of a picture': { extra: { behind: Buffer.from(NAME) }, fails: NEW },
    'a second place that was not on the list': {
      set: (x) => {
        x.desk.words = (file, page) => (file === 'made' && page === 2 ? [line(NAME)] : []);
      },
      fails: 'nothing left over',
    },
    'a place that was not painted': {
      set: (x) => {
        x.desk.misses = (page) => page === 3;
      },
      fails: 'every place is black',
    },
    'a page that shows something else': {
      set: changes('render', (folder) => {
        // The first five pages are drawn from both files, the old one and the new one in turn.
        if (!readdirSync(folder).includes('p-4.raw')) return;
        const [, , , [wide = 0, high = 0] = []] = JSON.parse(
          readFileSync(join(folder, 'sizes.json'), 'utf8'),
        ) as [number, number][];
        writeFileSync(join(folder, 'p-4.raw'), deflateRawSync(Buffer.alloc(wide * high * 3)));
      }),
      fails: 'the rest looks the same',
    },
  };
  for (const [what, { extra, set, fails }] of Object.entries(plants))
    it(what, async (t) => {
      const x = await jobLab(t);
      const w = await x.p.atWork();
      const c = await listed(x, w, await letter());
      const before = x.blobs();
      if (extra !== undefined) x.desk.extra = extra;
      set?.(x);
      const done = await agreed(x, w, c);
      assert.equal(answerOf(done)['state'], 'declined', words(done));
      assert.ok(failedIn(done).includes(fails), failedIn(done).join(', '));
      assert.equal(done.isError, true);
      nothingMade(x, before);
    });
  it('a name on page 501, which is more than one job looks through', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const before = x.blobs();
    const pages = Array.from({ length: 501 }, (_, i) => (i === 500 ? NAME : `sheet ${i + 1}`));
    const c = await x.job(w, [await textPdf(pages)], GONE({ text: NAME }));
    assert.deepEqual([answerOf(c)['state'], answerOf(c)['code']], ['failed', 'too_large'], words(c));
    assert.deepEqual(x.p.cards('redact_review'), []);
    nothingMade(x, before);
  });
});

describe('redact.review_bound', () => {
  it('without "These are all" nothing is painted, and a word of the owner on something else ends it', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await listed(x, w, await letter());
    const before = x.blobs();
    assert.ok(!opsOf(x).includes('rebuild'));
    const next = await x.goOn(w, c, 'owner_message');
    assert.equal(answerOf(next)['state'], 'cancelled', words(next));
    assert.equal(x.asked('redact_review').state, 'superseded');
    assert.ok(!opsOf(x).includes('rebuild'));
    nothingMade(x, before);
  });
  it('a place that is missing goes on the list, and a yes to the list before counts for nothing', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await listed(x, w, await letter());
    const { digest } = listOf(x);
    const area = { left: 0.1, top: 0.4, right: 0.5, bottom: 0.5 };
    const missing = { action: 'missing', digest, page: 2, area };
    for (const wrong of [
      { ...missing, page: 4 },
      { ...missing, area: { ...area, right: 1.2 } },
      { ...missing, area: { ...area, right: 0.1 } },
      { ...missing, more: 1 },
      { action: 'all' },
      { action: 'all', digest: 'f'.repeat(64) },
    ])
      assert.throws(() => x.replies('redact_review', wrong), Error, JSON.stringify(wrong));
    x.replies('redact_review', missing);
    assert.equal(x.asked('redact_review').state, 'open');
    assert.deepEqual(
      listOf(x).places.map((p) => [p.page, p.by]),
      [
        [1, 'text'],
        [3, 'text'],
        [2, 'owner'],
      ],
    );
    assert.throws(() => x.replies('redact_review', { action: 'all', digest }), { code: 'conflict' });
    const done = await agreed(x, w, c);
    assert.equal(answerOf(done)['state'], 'done', words(done));
    const asked = x.desk.of('docs.start').map((s) => s.params as { op: string; pages: { areas?: [] }[] });
    const painted = asked.find((s) => s.op === 'rebuild');
    assert.deepEqual(
      painted?.pages.map((p) => p.areas?.length),
      [1, 1, 1],
    );
  });
  it('a place that was marked by mistake goes off the list: it stays as it was, and the bot hears of it', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await listed(x, w, await letter());
    const { digest } = listOf(x);
    const off = { action: 'wrong', digest, place: 1 };
    for (const wrong of [
      { ...off, place: 2 },
      { ...off, place: -1 },
      { ...off, place: 0.5 },
      { ...off, page: 1 },
      { action: 'wrong', digest },
      { action: 'all', digest, place: 1 },
    ])
      assert.throws(() => x.replies('redact_review', wrong), Error, JSON.stringify(wrong));
    x.replies('redact_review', off);
    assert.deepEqual(
      listOf(x).places.map((p) => p.page),
      [1],
    );
    assert.throws(() => x.replies('redact_review', { action: 'all', digest }), { code: 'conflict' });
    const done = await agreed(x, w, c);
    assert.equal(answerOf(done)['state'], 'done', words(done));
    assert.match(words(done), /What you took off the list was not blacked out/);
    const asked = x.desk.of('docs.start').map((s) => s.params as { op: string; pages: { areas?: [] }[] });
    assert.deepEqual(
      asked.find((s) => s.op === 'rebuild')?.pages.map((p) => p.areas?.length ?? 0),
      [1, 0, 0],
    );
  });
  it('beside a place that was taken off, the same name anywhere else still keeps the file in', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await listed(x, w, await letter());
    x.replies('redact_review', { action: 'wrong', digest: listOf(x).digest, place: 1 });
    x.desk.words = (file, page) => (file === 'made' && page === 2 ? [line(NAME)] : []);
    const done = await agreed(x, w, c);
    assert.equal(answerOf(done)['state'], 'declined', words(done));
    assert.ok(failedIn(done).includes('nothing left over'), failedIn(done).join(', '));
  });
  for (const [what, change] of [
    [
      'a list that was changed after the yes',
      (x: JobLab) =>
        x.p.tx((tx) =>
          tx.prepare("UPDATE file_jobs SET outputs = json_remove(outputs, '$.review.places[0]')").run([]),
        ),
    ],
    [
      'a file that was changed after the yes',
      (x: JobLab) => {
        const place = join(x.desk.root, 'work/file-jobs');
        for (const id of readdirSync(place)) writeFileSync(join(place, id, 'input-1'), '%PDF-1.7 another');
      },
    ],
  ] as const)
    it(`${what} is not painted`, async (t) => {
      const x = await jobLab(t);
      const w = await x.p.atWork();
      const c = await listed(x, w, await letter());
      const before = x.blobs();
      x.replies('redact_review', { action: 'all', digest: listOf(x).digest });
      change(x);
      const next = await x.goOn(w, c);
      assert.deepEqual(
        [answerOf(next)['state'], answerOf(next)['code']],
        ['failed', 'conflict'],
        words(next),
      );
      assert.ok(!opsOf(x).includes('rebuild'));
      await until('the folder is gone', () => readdirSync(join(x.desk.root, 'work/file-jobs')).length === 0);
      nothingMade(x, before);
    });
  it('two lists wait: a yes to the first is a yes to that one alone', async (t) => {
    const x = await jobLab(t);
    const [w, other] = [await x.p.atWork(), await x.p.atWork()];
    const first = await listed(x, w, await letter());
    // In one run nothing begins while a call of it waits for the owner.
    const held = await x.job(w, [await textPdf([`To ${NAME}`])], GONE({ text: NAME }));
    assert.match(words(held), /an earlier call still waits/);
    assert.equal(x.rows().length, 1);
    const second = await listed(x, other, await textPdf([`To ${NAME}`]));
    const [one, two] = [first, second].map((c) => answerOf(c)['jobId'] as string);
    const { digest } = listOf(x, one);
    x.replies('redact_review', { action: 'all', digest }, { jobId: one ?? '' });
    // A call can be woken without an answer to its own list.
    const still = await x.goOn(other, second);
    assert.deepEqual([answerOf(still)['jobId'], answerOf(still)['state']], [two, 'review']);
    assert.deepEqual(still.wait, second.wait, 'it waits on, and no longer than before');
    const done = await x.goOn(w, first);
    assert.deepEqual([answerOf(done)['jobId'], answerOf(done)['state']], [one, 'done'], words(done));
    const states = x.rows().map((r) => [r['id'], r['state']]);
    assert.deepEqual(states, [
      [one, 'done'],
      [two, 'review'],
    ]);
    assert.equal(x.asked('redact_review', two).state, 'open');
    x.replies('redact_review', { action: 'all', digest: listOf(x, two).digest }, { jobId: two ?? '' });
    assert.equal(answerOf(await x.goOn(other, second))['state'], 'done');
  });
  it('no time takes the list from the owner who has asked for it', async (t) => {
    const x = await jobLab(t);
    const c = await listed(x, await x.p.atWork(), await letter());
    assert.equal(c.wait?.expiresAt, Number.MAX_SAFE_INTEGER);
  });
  it('file hold: upkeep leaves a review open when its run ends during an update', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    await listed(x, w, await letter());
    x.p.port('engine').cancel(w.run.id, 'pause');
    await w.end();
    x.p.tx(closeQuestions);
    assert.equal(x.asked('redact_review').state, 'open');
    assert.equal(stateOf(x), 'review');
  });
  it('file hold: after the time for an answer the card takes none and the owner hears why', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await listed(x, w, await letter());
    const next = await x.goOn(w, c, 'expired');
    assert.equal(answerOf(next)['state'], 'cancelled');
    assert.equal(x.asked('redact_review').state, 'expired');
    await w.end();
    assert.deepEqual(
      x.p.cards('notice').map((card) => card.body['code']),
      ['file_job_ended'],
    );
  });
});

describe('answered.goes_on: what the owner has answered goes on by itself, whoever still asks for it', () => {
  const [LOOK_MS, LONG_MS] = [20, 3_600_000];
  /** The yes is there, and the Mac is locked. */
  async function answered(t: TestContext, o = {}): Promise<{ x: JobLab; w: AtWork; id: string }> {
    const x = await jobLab(t, { lookMs: LOOK_MS, ...o });
    const w = await x.p.atWork();
    const c = await listed(x, w, await letter());
    x.desk.locked = true;
    const next = await agreed(x, w, c);
    assert.equal(next.unsupported?.kind, 'needs_you', words(next));
    assert.match(words(next), /by itself/);
    assert.ok(!opsOf(x).includes('rebuild'));
    return { x, w, id: answerOf(c)['jobId'] as string };
  }
  const isOver = (x: JobLab): boolean =>
    ['done', 'declined', 'failed', 'cancelled'].includes(String(stateOf(x)));
  const asLate = (x: JobLab, what: string): void =>
    x.p.tx((tx) => {
      tx.prepare('UPDATE file_jobs SET outputs = json_set(outputs, ?, 1)').run([what]);
    });
  const notices = (x: JobLab): string[] => x.p.cards('notice').map((c) => c.body['code'] as string);

  it('the run is still there: it hears of the file, and the owner sees it once', async (t) => {
    const { x, w, id } = await answered(t);
    x.desk.locked = false;
    await until('it went on by itself', () => stateOf(x) === 'done');
    assert.deepEqual(x.shown(), [], 'its run shows it');
    const done = await x.call(w, 'file_job', { op: 'status', jobId: id });
    assert.equal(answerOf(done)['state'], 'done', words(done));
    assert.equal(x.shown().length, 1);
    await w.end();
    await until('its end was heard', () => x.p.run(w.run.id).state === 'succeeded');
    assert.equal(x.shown().length, 1);
  });
  it('the run is over: the job lives on, and shows its file without anybody asking', async (t) => {
    const { x, w } = await answered(t);
    await w.end();
    assert.equal(x.p.run(w.run.id).state, 'succeeded');
    assert.equal(stateOf(x), 'review');
    assert.deepEqual(x.shown(), []);
    x.desk.locked = false;
    await until('the file is there', () => x.shown().length === 1);
    assert.equal(stateOf(x), 'done');
    const [file] = x.shown();
    assert.deepEqual((await census(await x.bytes(file?.blob ?? ''))).residues, []);
    assert.deepEqual(notices(x), ['file_job_ready']);
  });
  it('it ended while its run was at something else: the end of the run shows the file', async (t) => {
    const { x, w } = await answered(t);
    x.desk.locked = false;
    await until('it went on by itself', () => stateOf(x) === 'done');
    await w.end();
    await until('the file is there', () => x.shown().length === 1);
  });
  it('file hold: a deadline leaves the finished file to be shown once', async (t) => {
    const { x, w } = await answered(t);
    x.desk.locked = false;
    await until('the job ends', () => isOver(x));
    assert.deepEqual(x.shown(), []);
    x.p.port('engine').cancel(w.run.id, 'deadline');
    await w.end();
    assert.deepEqual(notices(x), ['file_job_ready']);
    assert.equal(x.shown().length, 1);
  });
  it('the owner stops the run: the job ends with it', async (t) => {
    const { x, w } = await answered(t);
    x.p.port('engine').cancel(w.run.id, x.p.phone.deviceId);
    await w.end();
    await until('it is over', () => isOver(x));
    assert.equal(stateOf(x), 'cancelled');
    assert.deepEqual([opsOf(x).includes('rebuild'), x.shown()], [false, []]);
  });
  it('file hold: an update cancels the run, and the next daemon finishes the agreed job', async (t) => {
    const timers = watchTimers(t);
    // The simulated crash abandons the old daemon without cancelling its unlock timer.
    t.after(() => timers.open.forEach((timer) => timer.cancel()));
    const { x, w } = await answered(t, { lookMs: LONG_MS });
    const pause = x.p.port('engine').pause('update');
    await w.end();
    await pause;
    assert.equal(x.p.run(w.run.id).state, 'cancelled');
    assert.equal(stateOf(x), 'review');
    await x.p.crash();
    // A paused start leaves file jobs dormant until the update releases its hold.
    assert.equal(x.p.f.host?.ready('file-jobs'), false);
    assert.equal(stateOf(x), 'review');
    x.desk.locked = false;
    await x.p.port('engine').resume('update');
    assert.equal(await x.p.f.host?.need('file-jobs'), 'ready');
    await until('the job ends', () => isOver(x));
    assert.equal(stateOf(x), 'done');
    assert.equal(x.shown().length, 1);
    assert.deepEqual(notices(x), ['file_job_ready']);
  });
  it('nobody unlocks the Mac for a day: it waits on, and is done once somebody does', async (t) => {
    const { x, w } = await answered(t, { lookMs: LONG_MS });
    await w.end();
    asLate(x, '$.review.answeredAt');
    x.p.tx((tx) => tx.prepare('UPDATE file_jobs SET created_at = 1').run([]));
    await x.jobs.look();
    assert.deepEqual([stateOf(x), notices(x)], ['review', []]);
    x.desk.locked = false;
    await x.jobs.look();
    await until('the file is there', () => x.shown().length === 1);
  });
  it('it fails after its run: the owner is told what there is not, and why', async (t) => {
    const { x, w } = await answered(t);
    await w.end();
    x.desk.misses = () => true;
    x.desk.locked = false;
    await until('it is over', () => isOver(x));
    assert.equal(stateOf(x), 'declined');
    assert.deepEqual([notices(x), x.shown()], [['file_job_ended'], []]);
    const [notice] = x.p.cards('notice');
    assert.match(JSON.stringify(notice?.body), /There is no new file of .+every place is black/);
    await until('the folder is gone', () => readdirSync(join(x.desk.root, 'work/file-jobs')).length === 0);
  });
  it('a daemon that was started anew goes on with it', async (t) => {
    const timers = watchTimers(t);
    // The timer of the one that is gone would keep this process alive.
    t.after(() => timers.open.forEach((timer) => timer.cancel()));
    const { x, w } = await answered(t, { lookMs: LONG_MS });
    await w.end();
    await x.p.crash();
    assert.equal(await x.p.f.host?.need('file-jobs'), 'ready');
    assert.equal(stateOf(x), 'review');
    x.desk.locked = false;
    await x.jobs.look();
    await until('the file is there', () => x.shown().length === 1);
  });
  it('a Mac that is unlocked in the middle of a look is looked at again at once', async (t) => {
    const { x } = await answered(t, { lookMs: LONG_MS });
    const call = x.desk.helper.call.bind(x.desk.helper);
    const [wasRead, goesOn] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const held: Helper['call'] = async (method, params) => {
      const answer = await call(method, params);
      if (method === 'system.session_state') {
        wasRead.resolve();
        await goesOn.promise;
      }
      return answer;
    };
    x.desk.helper.call = held;
    const first = x.jobs.look();
    await wasRead.promise;
    x.desk.locked = false;
    const second = x.jobs.look();
    goesOn.resolve();
    await Promise.all([first, second]);
    await until('it went on', () => stateOf(x) === 'done');
  });
  it('the end of a pause lets it go on at once', async (t) => {
    const { x, w } = await answered(t, { lookMs: LONG_MS });
    await w.end();
    x.desk.locked = false;
    x.p.tx((tx) => tx.append({ type: 'system.resumed', payload: { by: 'owner' } }));
    await until('the file is there', () => x.shown().length === 1);
  });
  it('a file that came back while the Mac was locked is looked at once it is not, after the run too', async (t) => {
    const x = await jobLab(t, { lookMs: LOOK_MS });
    const w = await x.p.atWork();
    await x.placed(w, 'a.pdf', await letter(), { origin: 'owner' });
    const c = await x.call(w, 'file_job', {
      ...{ op: 'start', app: 'acrobat', inputs: [{ path: 'a.pdf' }], options: GONE({ text: NAME }) },
    });
    x.desk.locked = true;
    const name = { left: 0.05, top: 0.05, right: 0.4, bottom: 0.09 };
    const bytes = await blackedOut(await letter(), { 1: [name], 3: [name] });
    const blob = await x.sent(bytes, 'application/pdf');
    x.replies('file_handoff', { action: 'give_back', blob, name: 'done.pdf' });
    assert.equal((await x.goOn(w, c)).unsupported?.kind, 'needs_you');
    await w.end();
    assert.equal(stateOf(x), 'review');
    x.desk.locked = false;
    await until('it was looked at', () => isOver(x));
    assert.equal(stateOf(x), 'done');
    const card = x.asked('file_handoff');
    assert.ok(card.kind === 'file_handoff');
    assert.equal(card.body.checked, 'passed', JSON.stringify(card.body));
    assert.deepEqual([x.shown(), notices(x)], [[], []], 'the card on which it came back shows it');
  });
});

describe('redact.fits: a new file never becomes larger than anybody here reads back', () => {
  const dpis = (x: JobLab): unknown[] =>
    x.desk
      .of('docs.start')
      .map((s) => s.params as { op: string; dpi?: number })
      .filter((s) => s.op === 'rebuild')
      .map((s) => s.dpi);
  it('with too many dots it is drawn with fewer, checked at those, and its card says so', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    x.desk.isTooLarge = (ask) => ask.op === 'rebuild' && (ask.dpi ?? 0) > 200;
    const done = await agreed(x, w, await listed(x, w, await letter()));
    assert.equal(answerOf(done)['state'], 'done', words(done));
    assert.deepEqual(dpis(x), [300, 200]);
    const [card] = x.p.cards('file');
    assert.match(card?.body['note'] as string, /Drawn at 200 dots an inch, so that it stays under 50 MB/);
    const looked = x.desk.of('docs.start').map((s) => s.params as { form?: string; dpi?: number });
    assert.deepEqual([...new Set(looked.flatMap((s) => (s.form === 'raw' ? [s.dpi] : [])))], [200]);
  });
  it('one that does not fit at all fails, and says what would help', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    x.desk.isTooLarge = (ask) => ask.op === 'rebuild';
    const done = await agreed(x, w, await listed(x, w, await letter()));
    assert.deepEqual([answerOf(done)['state'], answerOf(done)['code']], ['failed', 'too_large'], words(done));
    assert.match(words(done), /Ask for fewer pages at once/);
    assert.deepEqual(dpis(x), [300, 200, 150]);
  });
  it('what cannot fit is said before the owner looks at a single place', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    // Pictures of pages that hardly pack: the file would be larger than all of them together.
    x.desk.after = (ask, folder) => {
      if (ask.op !== 'render' || ask.form !== 'png' || ask.edge === undefined) return;
      const path = join(folder, 'p-1.png');
      writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.alloc(40 * 1024 * 1024, 1)]));
    };
    const c = await x.job(w, [await letter()], GONE({ text: NAME }));
    assert.deepEqual([answerOf(c)['state'], answerOf(c)['code']], ['failed', 'too_large'], words(c));
    assert.deepEqual([x.p.cards('redact_review'), dpis(x)], [[], []]);
  });
  it('a file of more than 50 MB is held against its digest in parts, and goes on after the yes', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const large = await made((pdf, l) => {
      pdf.addPage(A4).drawText(`Dear ${NAME}`, { x: 50, y: 780, size: 11, lineHeight: 14 });
      const ballast = Buffer.alloc(51 * 1024 * 1024, 32);
      pdf.context.register(l.PDFRawStream.of(pdf.context.obj({ Length: ballast.length }), ballast));
    });
    const done = await agreed(x, w, await listed(x, w, large));
    assert.equal(answerOf(done)['state'], 'done', words(done));
  });
});

describe('redact.only_new_objects', () => {
  it('of the source no object is in the new file: no link, field, title or attachment', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const l = await library();
    const pdf = await l.PDFDocument.load(await letter());
    pdf.setTitle(`Letter to ${NAME}`);
    await pdf.attach(Buffer.from(NAME), 'list.txt', { mimeType: 'text/plain' });
    pdf.getForm().createTextField('tenant').addToPage(pdf.getPage(1));
    const c = await listed(x, w, Buffer.from(await pdf.save({ useObjectStreams: false })));
    const done = await agreed(x, w, c);
    assert.equal(answerOf(done)['state'], 'done', words(done));
    const bytes = await x.bytes(x.shown()[0]?.blob ?? '');
    assert.deepEqual(await census(bytes), { pages: 3, pictures: 3, residues: [] });
    assert.doesNotMatch(bytes.toString('latin1'), /Muster|EmbeddedFile|AcroForm|Annots|\/Font/);
  });
  it('a file that is signed digitally is refused', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const before = x.blobs();
    const file = await signedForm(signer(t), { as: 'person' });
    const c = await x.job(w, [file], GONE({ text: NAME }));
    assert.equal(answerOf(c)['code'], 'conflict', words(c));
    assert.match(words(c), /signed digitally/);
    nothingMade(x, before);
  });
});

test('a crash while pages are painted: they are painted anew, and the owner is not asked again', async (t) => {
  const x = await jobLab(t);
  const timers = watchTimers(t);
  t.after(() => {
    watchFaults(null);
    // The job that stands still for the crash would keep this process alive until its longest time is over.
    for (const timer of timers.open) timer.cancel();
  });
  const w = await x.p.atWork();
  const c = await listed(x, w, await letter());
  const before = x.blobs();
  const reached = Promise.withResolvers<void>();
  watchFaults((point) => {
    if (point !== 'job_checked') return;
    reached.resolve();
    return new Promise(() => undefined);
  });
  void agreed(x, w, c).catch(() => undefined);
  await reached.promise;
  watchFaults(null);
  await x.p.crash();
  assert.equal(await x.p.f.host?.need('file-jobs'), 'ready');
  await until('it is over', () => stateOf(x) === 'done');
  assert.equal(x.p.cards('redact_review').length, 1);
  assert.notEqual(x.asked('redact_review').state, 'open');
  assert.equal(x.blobs(), before + 1);
  await until('the folder is gone', () => readdirSync(join(x.desk.root, 'work/file-jobs')).length === 0);
});

test('a crash while a file that came back is looked at: it is not tried again, and the file stays the owner’s', async (t) => {
  const x = await jobLab(t, { lookMs: 20 });
  const timers = watchTimers(t);
  t.after(() => {
    watchFaults(null);
    for (const timer of timers.open) timer.cancel();
  });
  const w = await x.p.atWork();
  await x.placed(w, 'a.pdf', await letter(), { origin: 'owner' });
  const c = await x.call(w, 'file_job', {
    ...{ op: 'start', app: 'acrobat', inputs: [{ path: 'a.pdf' }], options: GONE({ text: NAME }) },
  });
  const blob = await x.sent(await textPdf(['Dear reader', 'two', 'three']), 'application/pdf');
  x.replies('file_handoff', { action: 'give_back', blob, name: 'done.pdf' });
  const reached = Promise.withResolvers<void>();
  watchFaults((point) => {
    if (point !== 'job_checked') return;
    reached.resolve();
    return new Promise(() => undefined);
  });
  void x.goOn(w, c).catch(() => undefined);
  await reached.promise;
  watchFaults(null);
  const asked = x.desk.of('docs.start').length;
  await x.p.crash();
  assert.equal(await x.p.f.host?.need('file-jobs'), 'ready');
  await until('it is over', () => stateOf(x) === 'done');
  const card = x.asked('file_handoff');
  assert.ok(card.kind === 'file_handoff');
  assert.deepEqual([card.body.checked, card.body.returned?.blob], ['none', blob]);
  assert.equal(x.desk.of('docs.start').length, asked, 'nobody looks at it a second time');
});
