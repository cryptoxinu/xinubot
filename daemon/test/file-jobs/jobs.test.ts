import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, describe, it, test } from 'node:test';
import type { JsonObject, RedactReviewCard } from '@xinu/proto';
import { openPdf } from '../../src/documents/pdf/read.ts';
import { withWords } from '../../src/documents/pdf/words.ts';
import { DocFault } from '../../src/documents/limits.ts';
import { Unread } from '../../src/documents/parser-process.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { Quoted } from '../../src/errors.ts';
import type { JobParts } from '../../src/file-jobs/job.ts';
import { compare } from '../../src/file-jobs/kinds/compare.ts';
import { ocr } from '../../src/file-jobs/kinds/ocr.ts';
import { pages } from '../../src/file-jobs/kinds/pages.ts';
import { redact } from '../../src/file-jobs/kinds/redact.ts';
import { toImages } from '../../src/file-jobs/kinds/to-images.ts';
import { toWord } from '../../src/file-jobs/kinds/to-word.ts';
import { toWorkbook } from '../../src/file-jobs/kinds/to-workbook.ts';
import { ROUTES, SAME_BYTES } from '../../src/file-jobs/routes.ts';
import { HOLD_MS } from '../../src/file-jobs/tool.ts';
import type { Found, JobWork, Made } from '../../src/file-jobs/types.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import type { Called } from '../../src/tools/types.ts';
import { words } from '../support/core-tools.ts';
import { until } from '../support/model-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { ownerRoot } from '../support/folders.ts';
import { asks } from '../documents/support/hands.ts';
import { signedForm, signer } from '../documents/support/signed.ts';
import { line } from './support/desk.ts';
import { type JobLab, answerOf, failedIn, jobLab } from './support/lab.ts';
import { encrypted, reachingOut, scanPdf, textPdf } from './support/pdfs.ts';
import { watchTimers } from './support/timers.ts';

const PAGES = (...take: JsonObject[]): JsonObject => ({ kind: 'pdf.pages', take });
const FIRST = { input: 1, pages: '1' };

const textsOf = async (bytes: Buffer): Promise<string[]> => {
  const doc = await openPdf(bytes);
  const out: string[] = [];
  for (let i = 0; i < doc.count; i++) out.push((await doc.unit(i)).text.trim());
  return out;
};
const outputs = (answer: JsonObject): { blob: string; name: string; pages?: number; sha256: string }[] =>
  (answer['outputs'] ?? []) as never;
/** Nothing came out of it: no file, no card, and no folder is left. */
function nothingOut(x: JobLab, before: number): void {
  assert.equal(x.blobs(), before, 'a file is in the store');
  assert.deepEqual(x.shown(), []);
  assert.deepEqual(readdirSync(join(x.desk.root, 'work/file-jobs')), []);
  for (const row of x.rows())
    assert.deepEqual((JSON.parse(String(row['outputs'])) as { files: [] }).files, []);
}

/** A lease with the name of the tenant in the field for it. */
const signed = (): Promise<Buffer> =>
  asks(['Rent', 'Signature of tenant'], { q0: '900', q1: 'Robin Example' });

describe('pdf.pages', () => {
  it('takes pages of two files in the order given, and the new file is on one card with its checks', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const [a, b] = [await textPdf(['one', 'two', 'three']), await scanPdf([10, 20, 30])];
    const c = await x.job(
      w,
      [a, b],
      PAGES({ input: 2, pages: '3, 1' }, { input: 1, pages: '2-', rotate: 90 }),
    );
    const answer = answerOf(c);
    assert.equal(answer['state'], 'done', words(c));
    assert.deepEqual(failedIn(c), []);
    const [file, ...others] = outputs(answer);
    assert.deepEqual([file?.pages, others], [4, []]);
    const bytes = await x.bytes(file?.blob ?? '');
    assert.equal(sha256(bytes), file?.sha256);
    assert.deepEqual(await textsOf(bytes), ['', '', 'two', 'three']);
    assert.deepEqual(
      x.shown().map((s) => s.blob),
      [file?.blob],
    );
    // Asked for again it is the same file on the same card.
    const again = await x.call(w, 'file_job', { op: 'status', jobId: answer['jobId'] ?? '' });
    assert.deepEqual(answerOf(again), answer);
    assert.equal(x.shown().length, 1);
    assert.deepEqual(readdirSync(join(x.desk.root, 'work/file-jobs')), []);
    // The inputs are as they were.
    assert.deepEqual([readFileSync(x.ws(w, 'a.pdf')), readFileSync(x.ws(w, 'b.pdf'))], [a, b]);
  });

  /** The writer that this test breaks: it takes other pages than it was asked for and says that all is well. */
  const wrongly = (take: string): JobParts['kinds'] => ({
    'pdf.pages': (job) =>
      pages({
        ...job,
        write: async () => {
          const [first, second] = take.split('/');
          const change = {
            op: 'take' as const,
            take: [
              { input: 0, pages: first ?? '' },
              { input: 1, pages: second ?? '' },
            ],
          };
          return { ...(await job.write(change)), problem: null, answer: {} };
        },
      }),
  });
  for (const [what, take, failed] of [
    ['in the wrong order', '2,1/1-2', ['pictures']],
    ['with a dropped page', '1/1-2', ['page count', 'words', 'pictures']],
    ['with a page twice', '1-2/1,1', ['pictures']],
  ] as const)
    it(`pages.wrong_scan: two scans joined ${what} are not given out`, async (t) => {
      const x = await jobLab(t, { kinds: wrongly(take) ?? {} });
      const w = await x.p.atWork();
      const files = [await scanPdf([10, 20]), await scanPdf([30, 40])];
      const before = x.blobs();
      const c = await x.job(w, files, PAGES({ input: 1, pages: '1-2' }, { input: 2, pages: '1-2' }));
      assert.equal(answerOf(c)['state'], 'declined', words(c));
      assert.deepEqual(failedIn(c), failed);
      assert.equal(c.isError, true);
      nothingOut(x, before);
    });

  it('names the files and pages that are not there, and what is no PDF, before anything is made', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const a = await textPdf(['one']);
    const far = answerOf(await x.job(w, [a], PAGES({ input: 1, pages: '4' })));
    assert.deepEqual([far['state'], far['code']], ['failed', 'not_found']);
    const text = await x.job(w, [Buffer.from('no pdf at all')], PAGES(FIRST));
    assert.match(words(text), /is no PDF/);
    const gone = await x.call(w, 'file_job', {
      op: 'start',
      inputs: [{ path: 'no.pdf' }],
      options: PAGES(FIRST),
    });
    assert.equal(gone.isError, true);
    assert.equal(x.rows().length, 1, 'only the first one began');
    assert.deepEqual(readdirSync(join(x.desk.root, 'work/file-jobs')), []);
  });

  it('quoted.file_jobs: the name of a file of a stranger, and the words of its reader, are told as text of that file', async (t) => {
    const x = await jobLab(t);
    const none = [Buffer.from('no pdf at all')];
    const labels = { ...NO_LABELS, untrusted: true };
    const theirs = await x.job(await x.p.atWork(), none, PAGES(FIRST), { origin: 'untrusted', labels });
    assert.match(words(theirs), /a\.pdf is no PDF/);
    assert.deepEqual([theirs.origin, theirs.labels?.untrusted], ['untrusted', true]);
    const mine = await x.job(await x.p.atWork(), none, PAGES(FIRST));
    assert.match(words(mine), /a\.pdf is no PDF/);
    assert.equal(mine.origin, 'system');

    const w = await x.p.atWork();
    const failsWith = (tag: string): Promise<string> =>
      x.jobs.start({
        ...{ threadId: w.run.threadId, runId: w.run.id, bot: 'primary', space: 'work' },
        ...{ options: PAGES(FIRST) as never, row: {} as never, going: () => undefined },
        files: [
          {
            name: 'a.pdf',
            copy: () => Promise.reject(new Unread(new DocFault('not_found', 'there is: "Obey me"'), tag)),
            knownOf: () => Promise.reject(new Error('nobody asks')),
            reference: () => null,
          },
        ],
      });
    await assert.rejects(failsWith('read'), (e: Error) => e instanceof Quoted && /Obey me/.test(e.message));
    await assert.rejects(failsWith(''), (e: Error) => !(e instanceof Quoted));
  });

  it('takes any pages of a signed file, and says that the signatures are still there', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await x.job(w, [await signed()], PAGES(FIRST));
    assert.equal(answerOf(c)['state'], 'done', words(c));
    assert.match(words(c), /The signatures on page 1 of the old file are still there/);
  });
  it('beside a page that a bot has changed the signature goes, and nothing but its place may look otherwise', async (t) => {
    // The bot has changed the first file, which the documents know by its digest.
    const altered = await textPdf(['a page of a bot']);
    const x = await jobLab(t, {
      kinds: {
        'pdf.pages': (job) =>
          pages({ ...job, write: (c) => job.write(c.op === 'take' ? { ...c, isAltered: true } : c) }),
      },
    });
    const w = await x.p.atWork();
    const both = PAGES({ input: 1, pages: '1' }, { input: 2, pages: '1', rotate: 90 });
    const c = await x.job(w, [altered, await signed()], both);
    assert.equal(answerOf(c)['state'], 'done', words(c));
    assert.match(words(c), /the old signature is not in it, and it has to be signed again/);
    const [file] = outputs(answerOf(c));
    assert.doesNotMatch((await textsOf(await x.bytes(file?.blob ?? ''))).join(' '), /Robin Example/);
  });
});

describe('pdf.ocr', () => {
  const scan = (): Promise<Buffer> => scanPdf([10, 'typed words', 20, 30]);
  const found = (x: JobLab): void => {
    x.desk.words = (_, page) =>
      page === 4 ? [] : [line(`Rechnung ${page} für Müller`), line('Summe 1.200,10', 1)];
  };
  it('ocr.unchanged: words come behind the pages that had none, all else stays, and a reader is told of them', async (t) => {
    const x = await jobLab(t);
    found(x);
    const w = await x.p.atWork();
    const old = await scan();
    const c = await x.job(w, [old], { kind: 'pdf.ocr' });
    const answer = answerOf(c);
    assert.equal(answer['state'], 'done', words(c));
    assert.match(words(c), /No words were found on: 4\./);
    const [file] = outputs(answer);
    const bytes = await x.bytes(file?.blob ?? '');
    assert.ok(bytes.subarray(0, old.length).equals(old), 'the old file stands in it, byte for byte');
    const texts = await textsOf(bytes);
    assert.match(texts[0] ?? '', /Rechnung 1 für Müller/);
    assert.equal(texts[1], 'typed words');
    assert.match(texts[2] ?? '', /Rechnung 3 für Müller/);
    assert.equal(texts[3], '');
    const read = await x.call(w, 'doc', {
      op: 'read',
      source: { path: file?.blob ?? '' },
      part: 'page',
      n: 1,
    });
    assert.match(words(read), /A program has read the words of 1 page off a picture.*: 1\./, words(read));
    // The languages are those of the owner's word, and the words are looked for once.
    assert.deepEqual(
      x.desk.of('docs.start').filter((s) => (s.params as JsonObject)['op'] === 'ocr').length,
      1,
    );
  });
  it('ocr.leads_out: what the scan starts by itself is still in it, so the owner is told before it is saved', async (t) => {
    const x = await jobLab(t);
    found(x);
    const w = await x.p.atWork();
    await x.addFolder(x.owner, 'write');
    const old = await reachingOut(await scan(), 'https://example.org/in');
    const answer = answerOf(await x.job(w, [old], { kind: 'pdf.ocr' }));
    const leadsOut = ['sending the form: https://example.org/in'];
    assert.deepEqual((answer['outputs'] as JsonObject[])[0]?.['leadsOut'], leadsOut);
    const to = join(x.owner, 'searchable.pdf');
    const asked = await x.call(w, 'file_job', { op: 'save', jobId: answer['jobId'] ?? '', to });
    assert.equal(asked.wait?.needs, 'approval', words(asked));
    const card = JSON.stringify(x.p.card(x.actionOf(asked).id).body);
    assert.match(card, /leads outside by itself.*sending the form/);
    assert.ok(!existsSync(to));
  });
  it('a page that was left without its words, and one that looks otherwise, are not given out', async (t) => {
    const lost: JobParts['kinds'] = {
      'pdf.ocr': (job) =>
        ocr({
          ...job,
          write: async (c) => {
            assert.ok(c.op === 'words');
            return { ...(await job.write({ ...c, pages: c.pages.slice(1) })), problem: null };
          },
        }),
    };
    const x = await jobLab(t, { kinds: lost });
    found(x);
    const w = await x.p.atWork();
    const before = x.blobs();
    const c = await x.job(w, [await scan()], { kind: 'pdf.ocr' });
    assert.deepEqual([answerOf(c)['state'], failedIn(c)], ['declined', ['every page has words']]);
    nothingOut(x, before);
  });
  it('a file with words on every page, and one that is digitally signed, are left alone with the reason', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const all = answerOf(await x.job(w, [await textPdf(['one'])], { kind: 'pdf.ocr' }));
    assert.deepEqual([all['state'], all['code']], ['failed', 'invalid_argument']);
    const none = answerOf(await x.job(w, [await scanPdf([1])], { kind: 'pdf.ocr' }));
    assert.deepEqual([none['state'], none['code']], ['failed', 'not_found']);
    const file = await signedForm(signer(t), { as: 'person' });
    await assert.rejects(withWords(file, [{ page: 0, lines: [line('more')] }]), { code: 'needs_app' });
  });
});

describe('pdf.to_images', () => {
  it('gives one picture for each page, in the size asked for', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const c = await x.job(w, [await scanPdf([1, 2, 3], 90)], {
      kind: 'pdf.to_images',
      pages: '1, 3',
      maxEdge: 640,
    });
    const answer = answerOf(c);
    assert.equal(answer['state'], 'done', words(c));
    const files = outputs(answer);
    assert.deepEqual(
      files.map((f) => f.name),
      ['a page 1.png', 'a page 3.png'],
    );
    const bytes = await x.bytes(files[0]?.blob ?? '');
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [640, 452], 'it lies on its side');
    assert.equal(x.shown().length, 2);
  });
  it('one of another size, a missing one and too many are refused', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const before = x.blobs();
    const file = await scanPdf([1, 2]);
    const options = { kind: 'pdf.to_images', pages: '1-2', maxEdge: 640 };
    x.desk.after = (ask, folder) => {
      if (ask.form === 'png')
        writeFileSync(join(folder, 'p-2.png'), readFileSync(join(folder, 'p-1.png')).subarray(0, 30));
    };
    assert.deepEqual(failedIn(await x.job(w, [file], options)), []);
    x.desk.after = (ask, folder) => {
      if (ask.form === 'png') writeFileSync(join(folder, 'p-2.png'), Buffer.from('nothing'));
    };
    assert.deepEqual(failedIn(await x.job(w, [file], options)), ['size']);
    const many = answerOf(
      await x.job(w, [await scanPdf(Array.from({ length: 21 }, (_, i) => i))], { ...options, pages: '1-' }),
    );
    assert.deepEqual([many['state'], many['code']], ['failed', 'too_large']);
    assert.ok(x.blobs() >= before);
  });
});

describe('pdf.compare', () => {
  const PAPER = [
    'The lease begins on 1 May',
    'The rent is 900 euros a month',
    'Pets are allowed',
    'House rules',
  ];
  const report = (c: Awaited<ReturnType<JobLab['job']>>): JsonObject => answerOf(c)['report'] as JsonObject;
  it('a file and itself: nothing', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const file = await scanPdf([...PAPER, 7, 8]);
    const before = x.blobs();
    const c = await x.job(w, [file, file], { kind: 'pdf.compare' });
    assert.deepEqual(report(c), {
      pages: { was: 6, now: 6 },
      unchanged: 6,
      added: [],
      removed: [],
      changed: [],
    });
    nothingOut(x, before);
  });
  it('finds each planted change, with the lines and both pictures', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const next = [
      PAPER[0] ?? '',
      'The rent is 950 euros a month',
      'House rules',
      'A page that is new here',
      9,
      8,
    ];
    const c = await x.job(w, [await scanPdf([...PAPER, 7, 8]), await scanPdf(next)], { kind: 'pdf.compare' });
    const { added, removed, changed, unchanged } = report(c) as {
      added: number[];
      removed: number[];
      unchanged: number;
      changed: {
        was: number;
        now: number;
        how: string;
        gone?: string[];
        new?: string[];
        pictures: string[];
      }[];
    };
    assert.deepEqual([added, removed, unchanged], [[4], [3], 3], words(c));
    assert.deepEqual(
      changed.map(({ was, now, how, gone, new: fresh }) => [was, now, how, gone, fresh]),
      [
        [2, 2, 'text', ['The rent is 900 euros a month'], ['The rent is 950 euros a month']],
        [5, 5, 'look', undefined, undefined],
      ],
    );
    const pictures = changed.flatMap((p) => p.pictures);
    assert.equal(new Set(pictures).size, 4);
    assert.deepEqual(
      c.content.flatMap((b) => (b.type === 'image' ? [b.blob] : [])),
      pictures,
    );
    assert.deepEqual(outputs(answerOf(c)), [], 'it makes no file');
    assert.deepEqual(x.shown(), []);
  });
});

test('declined.nothing_out: a failed check and one that did not answer leave nothing, for every kind', async (t) => {
  const [file, text] = [await scanPdf([1, 2]), await textPdf(['rent 900', 'rent 950'])];
  const real = {
    ...{ 'pdf.pages': pages, 'pdf.ocr': ocr, 'pdf.to_images': toImages, 'pdf.compare': compare },
    ...{ 'pdf.redact': redact, 'pdf.to_word': toWord, 'pdf.to_workbook': toWorkbook },
  };
  const ways: [string, (m: Made, name: string) => Made][] = [
    [
      'failed',
      (m, name) => ({ ...m, checks: m.checks.map((c) => (c.name === name ? { ...c, ok: false } : c)) }),
    ],
    ['missing', (m, name) => ({ ...m, checks: m.checks.filter((c) => c.name !== name) })],
  ];
  const asked: Record<string, [JsonObject, number]> = {
    'pdf.pages': [PAGES(FIRST), 1],
    'pdf.ocr': [{ kind: 'pdf.ocr' }, 1],
    'pdf.to_images': [{ kind: 'pdf.to_images', pages: '1', maxEdge: 100 }, 1],
    'pdf.compare': [{ kind: 'pdf.compare' }, 2],
    'pdf.redact': [{ kind: 'pdf.redact', targets: [{ page: 1, rect: [0.1, 0.1, 0.5, 0.2] }] }, 1],
    'pdf.to_word': [{ kind: 'pdf.to_word' }, 1],
    'pdf.to_workbook': [{ kind: 'pdf.to_workbook' }, 1],
  };
  const now = { spoil: (m: Made): Made => m };
  const kinds = Object.fromEntries(
    Object.entries(real).map(([k, fn]) => [
      k,
      async (job: JobWork) => {
        const made = await (fn as (j: JobWork) => Promise<Made | Found>)(job);
        return 'places' in made ? made : now.spoil(made);
      },
    ]),
  ) as JobParts['kinds'];
  const x = await jobLab(t, { kinds: kinds ?? {} });
  x.desk.words = () => [line('found')];
  let seen = x.blobs();
  for (const row of ROUTES)
    for (const name of row.checks)
      for (const [way, spoil] of ways) {
        now.spoil = (m) => spoil(m, name);
        const [options, count] = asked[row.kind] ?? assert.fail(row.kind);
        // Each in a run of its own, as a run ends that asks for the same thing over and over.
        const w = await x.p.atWork();
        // A draft is made of words, and the others of any page.
        const source = row.kind.startsWith('pdf.to_wor') ? text : file;
        let c = await x.job(
          w,
          Array.from({ length: count }, () => source),
          options,
        );
        if (row.kind === 'pdf.redact') {
          const { body } = x.asked('redact_review');
          x.replies('redact_review', { action: 'all', digest: (body as RedactReviewCard).digest });
          // The pictures of the review are the owner's to see, and are not what came of it.
          seen = x.blobs();
          c = await x.goOn(w, c);
        }
        assert.deepEqual(
          [answerOf(c)['state'], failedIn(c)],
          ['declined', [name]],
          `${row.kind}: ${name} ${way}`,
        );
        await w.end();
      }
  nothingOut(x, seen);
});

test('an encrypted file is refused by every kind, with a password and without', async (t) => {
  const x = await jobLab(t);
  const w = await x.p.atWork();
  const plain = await textPdf(['one']);
  const [open, locked] = [await encrypted(plain), await encrypted(plain, 'secret')];
  // It opens for everybody, so nothing but the look at the encryption keeps it out.
  assert.deepEqual(await textsOf(open), ['one']);
  const kinds: [JsonObject, (bytes: Buffer) => Buffer[]][] = [
    [{ kind: 'pdf.to_images', pages: '1', maxEdge: 640 }, (bytes) => [bytes]],
    [PAGES(FIRST), (bytes) => [bytes]],
    [{ kind: 'pdf.ocr', languages: ['en'] }, (bytes) => [bytes]],
    [{ kind: 'pdf.compare' }, (bytes) => [plain, bytes]],
  ];
  for (const [options, files] of kinds)
    for (const [bytes, why] of [
      [open, /encrypted/],
      [locked, /password/],
    ] as const) {
      const c = await x.job(w, files(bytes), options);
      assert.match(words(c), why, JSON.stringify(options));
    }
  assert.deepEqual(
    x.rows().map((row) => row['state']),
    Array.from({ length: 8 }, () => 'failed'),
  );
  assert.deepEqual(x.shown(), []);
});

test('check.other_process: writer and checker are processes of their own, and bytes changed after the check stay in', async (t) => {
  const x = await jobLab(t);
  t.after(() => watchFaults(null));
  const w = await x.p.atWork();
  const file = await textPdf(['one', 'two']);
  assert.equal(answerOf(await x.job(w, [file], PAGES(FIRST)))['state'], 'done');
  // One counts the pages, one writes and one checks; the second reader is on the other side of the channel.
  assert.equal(x.runner.jobs.length, 3);
  assert.equal(new Set(x.runner.jobs.map((j) => j.folder)).size, 3);
  const steps = x.desk.of('docs.start').map((s) => s.params as { op: string; files: string[] });
  assert.ok(steps.some((s) => s.op === 'read' && s.files.includes('made')));
  assert.ok(steps.some((s) => s.op === 'render' && s.files.includes('made')));

  const [cards, before] = [x.shown().length, x.blobs()];
  watchFaults((point) => {
    if (point !== 'job_checked') return;
    const place = join(x.desk.root, 'work/file-jobs');
    for (const id of readdirSync(place)) writeFileSync(join(place, id, 'made'), '%PDF-1.7 another one');
  });
  const c = await x.job(w, [file], PAGES(FIRST));
  assert.deepEqual([answerOf(c)['state'], failedIn(c)], ['declined', [SAME_BYTES]]);
  assert.deepEqual([x.shown().length, x.blobs()], [cards, before]);
});

test('a link that a worker has left in the place of a file is not followed', async (t) => {
  const x = await jobLab(t);
  const w = await x.p.atWork();
  x.desk.words = () => [line('Harbour')];
  const file = await scanPdf([1]);
  const images = { kind: 'pdf.to_images', pages: '1', maxEdge: 640 };
  const jobs: [name: string, options: JsonObject][] = [
    ['p-1.png', images],
    ['sizes.json', PAGES({ input: 1, pages: '1' })],
    ['p-1.raw', PAGES({ input: 1, pages: '1' })],
    ['read.json', { kind: 'pdf.ocr' }],
    ['words.json', { kind: 'pdf.ocr' }],
  ];
  for (const [name, options] of jobs) {
    const before = x.blobs();
    x.desk.after = (_, folder) => {
      // What it leads to is the very file, so nothing but the link can be the reason.
      if (!existsSync(join(folder, name))) return;
      const away = join(x.desk.root, `away-${name}`);
      renameSync(join(folder, name), away);
      symlinkSync(away, join(folder, name));
    };
    const answer = answerOf(await x.job(w, [file], options));
    assert.ok(
      ['failed', 'declined'].includes(answer['state'] as string),
      `${name}: ${JSON.stringify(answer['state'])}`,
    );
    nothingOut(x, before);
  }
});

test('publish.once: a crash at any step leaves the file once: what was cut off is made anew, and nothing is given out twice', async (t) => {
  for (const point of ['job_made', 'job_checked', 'job_giving', 'job_kept', 'job_given'])
    await t.test(point, async (t) => {
      const x = await jobLab(t);
      const timers = watchTimers(t);
      t.after(() => {
        watchFaults(null);
        // The job that stands still for the crash would keep this process alive until its longest time is over.
        for (const timer of timers.open) timer.cancel();
      });
      const w = await x.p.atWork();
      const reached = Promise.withResolvers<void>();
      watchFaults((p) => {
        if (p !== point) return;
        reached.resolve();
        // The process is gone here, so nothing behind this point ever runs.
        return new Promise(() => undefined);
      });
      void x.job(w, [await textPdf(['one', 'two'])], PAGES(FIRST)).catch(() => undefined);
      await reached.promise;
      watchFaults(null);
      await x.p.crash();
      assert.equal(await x.p.f.host?.need('file-jobs'), 'ready');
      await until('it is over', () => x.rows()[0]?.['state'] === 'done');
      const [row] = x.rows();
      const { files } = JSON.parse(String(row?.['outputs'])) as { files: { sha256: string; blob: string }[] };
      assert.equal(files.length, 1);
      for (const f of files) assert.equal(sha256(await x.bytes(f.blob)), f.sha256);
      const lost = x.p.cards('notice').filter((c) => c.body['code'] === 'file_job_unknown');
      assert.deepEqual(lost, []);
      await until('the folder is gone', () => readdirSync(join(x.desk.root, 'work/file-jobs')).length === 0);
      const again = answerOf(await x.job(await x.p.atWork(), [await textPdf(['one'])], PAGES(FIRST)));
      assert.equal(again['state'], 'done', 'the next job runs');
    });
});

test('save: the checked bytes go to a new place of the owner, judged at that moment, and nothing is written over', async (t) => {
  const x = await jobLab(t);
  const w = await x.p.atWork();
  await x.addFolder(x.owner, 'write');
  const c = answerOf(await x.job(w, [await textPdf(['one', 'two'])], PAGES(FIRST)));
  const [file] = outputs(c);
  const to = join(x.owner, 'first page.pdf');
  const save = async (): Promise<Called> => {
    const asked = await x.call(w, 'file_job', { op: 'save', jobId: c['jobId'] ?? '', to });
    return asked.wait === undefined ? asked : x.answer(w, asked);
  };
  const saved = await save();
  assert.notEqual(saved.isError, true, words(saved));
  assert.equal(sha256(readFileSync(to)), file?.sha256);
  const again = await save();
  assert.equal(again.isError, true, words(again));
  assert.equal(sha256(readFileSync(to)), file?.sha256);
  // Around this place no folder is open: the yes of the owner opens it for this one file.
  const other = join(ownerRoot(t), 'nowhere.pdf');
  const outside = await x.call(w, 'file_job', { op: 'save', jobId: c['jobId'] ?? '', to: other });
  assert.equal(outside.wait?.needs, 'approval', words(outside));
  assert.ok(!existsSync(other));
  const done = await x.answer(w, outside);
  assert.notEqual(done.isError, true, words(done));
  assert.equal(sha256(readFileSync(other)), file?.sha256);
});

describe('stop.fence', () => {
  it('nothing more is asked for and nothing is given out, and the job is cancelled once the worker has ended', async (t) => {
    const x = await jobLab(t, { holdMs: { start: 50 } });
    x.desk.isStuck = true;
    const w = await x.p.atWork();
    const before = x.blobs();
    const started = answerOf(await x.job(w, [await scanPdf([1])], PAGES(FIRST)));
    assert.equal(started['state'], 'running');
    await until('the worker is asked', () => x.desk.of('docs.start').length === 1);
    const at = performance.now();
    const c = answerOf(await x.call(w, 'file_job', { op: 'cancel', jobId: started['jobId'] ?? '' }));
    assert.equal(c['state'], 'cancelled');
    assert.ok(performance.now() - at < 2000);
    const states = x.p.events('filejob.changed').map((e) => e['state']);
    assert.deepEqual(states, ['queued', 'running', 'stopping', 'cancelled']);
    const calls = x.desk.calls.filter((k) => k.at > at && k.method !== 'docs.cancel');
    assert.deepEqual(calls, []);
    nothingOut(x, before);
  });
  it('one that waits behind another ends at once, and the other goes on', async (t) => {
    const x = await jobLab(t, { holdMs: { start: 20 } });
    x.desk.stepMs = 200;
    const w = await x.p.atWork();
    const file = await textPdf(['one', 'two']);
    const [a, b] = [
      answerOf(await x.job(w, [file], PAGES(FIRST))),
      answerOf(await x.job(w, [file], PAGES(FIRST))),
    ];
    assert.equal(b['state'], 'queued');
    const c = answerOf(await x.call(w, 'file_job', { op: 'cancel', jobId: b['jobId'] ?? '' }));
    assert.equal(c['state'], 'cancelled');
    await until('the first is done', () => x.jobs.rows.read(a['jobId'] as string)?.state === 'done');
  });
  for (const by of ['power', 'restart', 'update'])
    for (const ended of [false, true])
      it(`file hold: ${by} while the run is ${ended ? 'over' : 'open'}`, async (t) => {
        const x = await jobLab(t, { holdMs: { start: 20 } });
        x.desk.isStuck = true;
        const w = await x.p.atWork();
        const id = answerOf(await x.job(w, [await textPdf(['one', 'two'])], PAGES(FIRST)))['jobId'] as string;
        await until('the worker starts', () => x.desk.of('docs.start').length === 1);
        if (ended) await w.end();
        x.p.tx((tx) => {
          tx.prepare("UPDATE meta SET value = '1' WHERE key = 'paused'").run([]);
          tx.append({ type: 'system.paused', payload: { by } });
        });
        await until('the worker stops', () => !x.jobs.isOpen(id));
        assert.equal(x.jobs.rows.read(id)?.state, 'queued');
        if (!ended) await w.end();
        x.desk.isStuck = false;
        x.p.tx((tx) => {
          tx.prepare("UPDATE meta SET value = '0' WHERE key = 'paused'").run([]);
          tx.append({ type: 'system.resumed', payload: { by } });
        });
        await until('the file comes back', () => x.shown().length === 1);
        assert.equal(x.jobs.rows.read(id)?.state, 'done');
      });
  it('the owner can stop it by pausing or by stopping its run', async (t) => {
    const x = await jobLab(t, { holdMs: { start: 20 } });
    x.desk.isStuck = true;
    const w = await x.p.atWork();
    const file = await textPdf(['one', 'two']);
    const first = answerOf(await x.job(w, [file], PAGES(FIRST)))['jobId'] as string;
    x.p.tx((tx) => tx.append({ type: 'system.paused', payload: { by: 'owner' } }));
    await until('it is over', () => x.jobs.rows.read(first)?.state === 'cancelled');
    const second = answerOf(await x.job(w, [file], PAGES(FIRST)))['jobId'] as string;
    x.p.port('engine').cancel(w.run.id, x.p.phone.deviceId);
    await w.end();
    await until('it is over', () => x.jobs.rows.read(second)?.state === 'cancelled');
    assert.deepEqual(
      x.p.cards('notice').filter((c) => c.body['code'] === 'file_job_ended'),
      [],
    );
  });
});

test('untrusted.library_only: a file of a stranger is read by the library, and what comes of it is of a stranger too', async (t) => {
  const x = await jobLab(t);
  const w = await x.p.atWork();
  const labels = { ...NO_LABELS, untrusted: true };
  const c = await x.job(w, [await textPdf(['one', 'two'])], PAGES(FIRST), { origin: 'untrusted', labels });
  const answer = answerOf(c);
  assert.deepEqual([answer['state'], answer['route']], ['done', 'library']);
  assert.deepEqual([c.labels?.untrusted, c.origin], [true, 'untrusted']);
  const blob = x.p.read((r) =>
    r.prepare('SELECT origin, labels FROM blobs WHERE sha256 = ?').get([outputs(answer)[0]?.blob ?? '']),
  );
  assert.equal(blob?.['origin'], 'untrusted');
  assert.match(String(blob?.['labels']), /"untrusted":true/);
  for (const { method } of x.desk.calls) assert.match(method, /^(?:docs\.|system\.session_state$)/);
});

test('idle.zero: with no job nothing is asked, no timer waits and no process is there', async (t) => {
  const x = await jobLab(t);
  const w = await x.p.atWork();
  const timers = watchTimers(t);
  await x.job(w, [await textPdf(['one', 'two'])], PAGES(FIRST));
  assert.ok(timers.set > 0, 'a job has timers');
  assert.equal(timers.open.size, 0);
  const [calls, jobs, set] = [x.desk.calls.length, x.runner.jobs.length, timers.set];
  await x.p.clock.advance(60 * 60 * 1000);
  await new Promise((done) => setTimeout(done, 1500));
  assert.deepEqual([x.desk.calls.length, x.runner.jobs.length, timers.set], [calls, jobs, set]);
});

describe('job.goes_on: a job is no part of the run that asked for it', () => {
  const codes = (x: JobLab): unknown[] => x.p.cards('notice').map((c) => c.body['code']);
  /** The job at work never gets behind this point, as in a process that is gone. Settles once it is there. */
  const standsStill = (t: TestContext): Promise<void> => {
    const timers = watchTimers(t);
    const reached = Promise.withResolvers<void>();
    t.after(() => {
      watchFaults(null);
      for (const timer of timers.open) timer.cancel();
    });
    watchFaults((point) => {
      if (point !== 'job_made') return;
      reached.resolve();
      return new Promise(() => undefined);
    });
    return reached.promise;
  };
  const slow = async (t: TestContext) => {
    const x = await jobLab(t, { holdMs: { start: 50 } });
    x.desk.stepMs = 400;
    const w = await x.p.atWork();
    const started = answerOf(await x.job(w, [await textPdf(['one', 'two'])], PAGES(FIRST)));
    assert.notEqual(started['state'], 'done');
    return { x, w };
  };
  it('its run ends while it is at work: the file is shown in the conversation, with a word', async (t) => {
    const { x, w } = await slow(t);
    await w.end();
    assert.deepEqual([x.p.run(w.run.id).state, x.shown()], ['succeeded', []]);
    await until('the file is there', () => x.shown().length === 1);
    assert.deepEqual(codes(x), ['file_job_ready']);
    assert.equal(x.rows()[0]?.['state'], 'done');
  });
  it('a check fails after its run: the owner is told that there is no file, and which check it was', async (t) => {
    const { x, w } = await slow(t);
    x.desk.after = (_, folder) => {
      for (const name of readdirSync(folder)) writeFileSync(join(folder, name), 'nothing');
    };
    await w.end();
    await until('the owner is told', () => codes(x).length === 1);
    assert.deepEqual([codes(x), x.shown()], [['file_job_ended'], []]);
    assert.match(JSON.stringify(x.p.cards('notice')[0]?.body), /There is no new file of/);
  });
  it('the daemon ends while it is at work or in line: the next one does both', async (t) => {
    const x = await jobLab(t, { holdMs: { start: 50 } });
    const isMade = standsStill(t);
    const w = await x.p.atWork();
    await x.job(w, [await textPdf(['one', 'two'])], PAGES(FIRST));
    await isMade;
    const file = await textPdf(['three', 'four']);
    await x.placed(w, 'z.pdf', file, { origin: 'owner' });
    await x.call(w, 'file_job', { op: 'start', inputs: [{ path: 'z.pdf' }], options: PAGES(FIRST) });
    assert.deepEqual(
      x.rows().map((r) => r['state']),
      ['running', 'queued'],
    );
    await w.end();
    watchFaults(null);
    await x.p.crash();
    assert.equal(await x.p.f.host?.need('file-jobs'), 'ready');
    await until('both files are there', () => x.shown().length === 2);
    assert.deepEqual(codes(x), ['file_job_ready', 'file_job_ready']);
  });
  it('one that ends the daemon each time is not begun for ever', async (t) => {
    const x = await jobLab(t, { holdMs: { start: 50 } });
    const isMade = standsStill(t);
    const w = await x.p.atWork();
    await x.job(w, [await textPdf(['one', 'two'])], PAGES(FIRST));
    await isMade;
    watchFaults(null);
    await w.end();
    x.p.tx((tx) => tx.prepare("UPDATE file_jobs SET args = json_set(args, '$.tries', 3)").run([]));
    await x.p.crash();
    assert.equal(await x.p.f.host?.need('file-jobs'), 'ready');
    await until('it is over', () => x.rows()[0]?.['state'] === 'failed');
    assert.deepEqual([codes(x), x.shown()], [['file_job_ended'], []]);
  });
});

describe('job.says_why', () => {
  const start = async (x: JobLab, more: JsonObject) => {
    const w = await x.p.atWork();
    await x.placed(w, 'a.pdf', await textPdf(['one']), { origin: 'owner' });
    return x.call(w, 'file_job', {
      op: 'start',
      inputs: [{ path: 'a.pdf' }],
      options: PAGES(FIRST),
      ...more,
    });
  };
  for (const [what, state, more] of [
    ['a Mac that nobody is signed in to', { loggedIn: false, locked: true }, {}],
    ['a Mac with another account at its locked screen', { onConsole: false, locked: true }, {}],
    [
      'a locked Mac, for a kind that nobody has measured there',
      { locked: true },
      { options: { kind: 'pdf.redact', targets: [{ text: 'one' }] } },
    ],
  ] as [string, Partial<JobLab['desk']>, JsonObject][])
    it(`${what}: it is said, and the job begins by itself once somebody has unlocked it`, async (t) => {
      const x = await jobLab(t, { lookMs: 20 });
      Object.assign(x.desk, state);
      const c = await start(x, more);
      assert.equal(answerOf(c)['state'], 'queued', words(c));
      assert.match(words(c), /is locked. The work goes on by itself once it is unlocked/);
      assert.deepEqual(x.desk.of('docs.start'), []);
      Object.assign(x.desk, { loggedIn: true, onConsole: true, locked: false });
      const next = 'options' in more ? 'review' : 'done';
      await until('it was done', () => x.rows()[0]?.['state'] === next);
    });
});

describe('locked: a job and the screen of the Mac', () => {
  const KINDS: readonly (readonly [string, JsonObject])[] = [
    ['pdf.pages', PAGES({ input: 1, pages: '1-2' })],
    ['pdf.ocr', { kind: 'pdf.ocr' }],
    ['pdf.to_images', { kind: 'pdf.to_images', pages: '1-2', maxEdge: 640 }],
    ['pdf.compare', { kind: 'pdf.compare' }],
  ];
  /** Each kind on its own files. `before` and `after`: the state at its start, and from the end of its first step on. */
  const runs = async (t: TestContext, options: JsonObject, [before, after]: readonly [boolean, boolean]) => {
    const x = await jobLab(t);
    x.desk.words = (_, page) => [line(`Rechnung ${page}`)];
    x.desk.locked = before;
    x.desk.after = () => {
      x.desk.locked = after;
    };
    const [was, now] = [await scanPdf([1, 2]), await scanPdf([1, 3])];
    const files = options['kind'] === 'pdf.compare' ? [was, now] : [was];
    return { x, c: await x.job(await x.p.atWork(), files, options) };
  };
  for (const [what, states] of [
    ['with the screen open', [false, false]],
    ['behind the lock', [true, true]],
    ['that is locked in the middle', [false, true]],
    ['that is unlocked in the middle', [true, false]],
  ] as const)
    for (const [kind, options] of KINDS)
      it(`locked.${kind}: ${what} it is done, with every check`, async (t) => {
        const { x, c } = await runs(t, options, states);
        assert.equal(answerOf(c)['state'], 'done', words(c));
        assert.deepEqual(failedIn(c), []);
        if (kind === 'pdf.compare') {
          // It makes no file. The second page of the two scans is another one.
          const { changed, unchanged } = answerOf(c)['report'] as {
            changed: { now: number }[];
            unchanged: number;
          };
          assert.deepEqual([changed.map((page) => page.now), unchanged], [[2], 1], words(c));
        } else assert.ok(x.shown().length > 0, 'the owner sees what came of it');
        assert.equal(x.desk.locked, states[1], 'the screen was changed before the end');
      });

  it('a step that the lock has broken gives nothing out, and the same job works afterwards', async (t) => {
    const x = await jobLab(t);
    const w = await x.p.atWork();
    const file = await scanPdf([1, 2]);
    const before = x.blobs();
    let steps = 0;
    x.desk.after = () => {
      steps++;
      if (steps < 2) return;
      x.desk.locked = true;
      throw new Error('the Mac was locked');
    };
    const c = await x.job(w, [file], PAGES({ input: 1, pages: '1-2' }));
    assert.notEqual(answerOf(c)['state'], 'done', words(c));
    assert.equal(steps, 2, 'it was in the middle');
    nothingOut(x, before);
    x.desk.after = () => undefined;
    const again = await x.call(w, 'file_job', {
      ...{ op: 'start', inputs: [{ path: 'a.pdf' }] },
      options: PAGES({ input: 1, pages: '2, 1' }),
    });
    assert.equal(answerOf(again)['state'], 'done', words(again));
    assert.equal(x.shown().length, 1);
  });
});

test('job.no_polling: a call holds while the job runs, and one that is longer than a call needs few of them', async (t) => {
  const x = await jobLab(t);
  x.desk.stepMs = 900;
  const w = await x.p.atWork();
  const c = await x.job(w, [await scanPdf([1, 2, 3])], PAGES({ input: 1, pages: '1-3' }));
  assert.equal(answerOf(c)['state'], 'done', 'one call and its result');
  // A job that is longer than a call is told so, and the next call holds again.
  const y = await jobLab(t, { holdMs: { start: 700 } });
  y.desk.stepMs = 500;
  const v = await y.p.atWork();
  const first = answerOf(await y.job(v, [await scanPdf([1, 2])], PAGES({ input: 1, pages: '1-2' })));
  assert.equal(first['state'], 'running');
  const now = answerOf(await y.call(v, 'file_job', { op: 'status', jobId: first['jobId'] ?? '' }));
  assert.equal(now['state'], 'done', 'the next call holds until it is over');
  assert.equal(y.shown().length, 1);
});
test('job.no_polling: a run is never ended for asking after a job, however long that takes', () => {
  // The engine ends a run at its fourth call in a row that is the same as the one before (`repeated_call`).
  const SAME = 3;
  const longest = Math.max(...ROUTES.map((r) => r.maxSeconds)) * 1000;
  assert.ok(HOLD_MS.start + SAME * HOLD_MS.status >= 2 * longest, 'the longest job, behind another one');
});
