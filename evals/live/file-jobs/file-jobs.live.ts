// Every kind of a file job on this Mac, with the real worker of Xinu Host and the real second reader, on files that are made
// here. It asks no model and no network, and costs nothing:
//   XINU_DOCS=<path of xinu-docs> [TIMES=10] [KINDS=pages,ocr] node --test evals/live/file-jobs/file-jobs.live.ts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { openPdf } from '../../../daemon/src/documents/pdf/read.ts';
import type { WordsLine } from '../../../daemon/src/documents/pdf/words.ts';
import type { Helper } from '../../../daemon/src/helper/client.ts';
import { answerOf, failedIn, jobLab } from '../../../daemon/test/file-jobs/support/lab.ts';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import { SHEETS, form, linesOf, report, scanOf, sheets } from '../../fixtures/file-jobs/files.ts';
import { RealWorker } from './host.ts';

const TOOL = process.env['XINU_DOCS'] ?? '';
const TIMES = Number(process.env['TIMES'] ?? 10);
const KINDS = process.env['KINDS']?.split(',');

type Case = {
  files: () => Promise<Buffer[]>;
  options: JsonObject;
  /** The lines of its scan, which nobody reads off the pictures then. */
  words?: readonly WordsLine[][];
  /** Vision reads the pictures. Its careful reader waits for a part that a virtual Mac does not have. */
  isReading?: true;
  /** What has to be true beside every check of the job. */
  holds: (answer: JsonObject, bytes: (blob: string) => Promise<Buffer>) => Promise<void> | void;
};
type Out = { blob: string; pages?: number }[];
const outputs = (answer: JsonObject): Out => (answer['outputs'] ?? []) as unknown as Out;
const flat = (text: string): string => text.normalize('NFC').replaceAll(/\s+/g, ' ');
const textsOf = async (bytes: Buffer): Promise<string[]> => {
  const doc = await openPdf(bytes);
  const out: string[] = [];
  for (let i = 0; i < doc.count; i++) out.push(flat((await doc.unit(i)).text));
  return out;
};
const count = (n: number) => (answer: JsonObject) => assert.equal(outputs(answer)[0]?.pages, n);
let scan: Promise<Buffer> | null = null;
const scanned = (): Promise<Buffer> =>
  (scan ??= sheets().then(async (all) => scanOf(await RealWorker.pictures(TOOL, all, SHEETS.length))));

async function hasNames(answer: JsonObject, bytes: (blob: string) => Promise<Buffer>): Promise<void> {
  const texts = await textsOf(await bytes(outputs(answer)[0]?.blob ?? ''));
  const missed = SHEETS.flatMap(({ names }, i) => names.filter((n) => !(texts[i] ?? '').includes(n)));
  assert.deepEqual(missed, [], 'names that were not found');
}

const CASES: Record<string, Case> = {
  pages: {
    files: async () => [await report(), await scanned()],
    options: {
      kind: 'pdf.pages',
      take: [
        { input: 1, pages: '2-4, 1' },
        { input: 2, pages: '2', rotate: 90 },
      ],
    },
    holds: count(5),
  },
  'pages of a form': {
    files: async () => [await form(), await scanned()],
    options: {
      kind: 'pdf.pages',
      take: [
        { input: 2, pages: '1' },
        { input: 1, pages: '1' },
      ],
    },
    holds: count(2),
  },
  ocr: {
    files: async () => [await scanned()],
    options: { kind: 'pdf.ocr' },
    isReading: true,
    holds: hasNames,
  },
  'ocr with words that are known': {
    files: async () => [await scanned()],
    options: { kind: 'pdf.ocr' },
    words: linesOf(),
    holds: hasNames,
  },
  pictures: {
    files: async () => [await report()],
    options: { kind: 'pdf.to_images', pages: '1-4', maxEdge: 1600 },
    holds: (answer) => assert.equal(outputs(answer).length, 4),
  },
  'compare with itself': {
    files: async () => [await report(), await report()],
    options: { kind: 'pdf.compare' },
    holds: (answer) => assert.match(JSON.stringify(answer['report']), /"changed":\[\]/),
  },
  'compare with a later one': {
    files: async () => [await report(), await report(true)],
    options: { kind: 'pdf.compare' },
    holds: (answer) => assert.match(JSON.stringify(answer['report']), /A line that was added later/),
  },
};

const isLocked = (): boolean =>
  /"IOConsoleLocked" = Yes/.test(
    execFileSync('/usr/sbin/ioreg', ['-n', 'Root', '-d1'], { encoding: 'utf8', maxBuffer: 1e8 }),
  );
const isVirtual = (): boolean =>
  execFileSync('/usr/sbin/sysctl', ['-n', 'kern.hv_vmm_present'], { encoding: 'utf8' }).trim() === '1';
const whyNot = (name: string, isReading = false): string | false => {
  if (TOOL === '') return 'XINU_DOCS names no worker';
  if (KINDS !== undefined && !KINDS.includes(name)) return 'it was not asked for';
  return isReading && isVirtual() ? 'a virtual Mac cannot read pictures with care' : false;
};
const median = (all: number[]): number => all.toSorted((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;

for (const [name, { files, options, words, isReading, holds }] of Object.entries(CASES))
  test(`${name}: ${TIMES} of ${TIMES}`, { skip: whyNot(name, isReading) }, async (t) => {
    const workers: RealWorker[] = [];
    const host = (folder: string): Helper => {
      workers.push(new RealWorker(TOOL, folder, words));
      return (workers.at(-1) as RealWorker).helper;
    };
    const x = await jobLab(t, { host });
    const { cost } = workers[0] ?? assert.fail('nobody works for the lab');
    const costs: { cpu: number; wall: number }[] = [];
    const given = await files();
    for (let i = 0; i < TIMES; i++) {
      // A run is ended when it asks for the same a fourth time, so each round is one of its own, and ends
      // with it: only so many work at a time.
      const w = await x.p.atWork();
      cost.cpu = 0;
      const began = performance.now();
      const c = await x.job(w, given, options);
      const answer = answerOf(c);
      assert.equal(answer['state'], 'done', `round ${i + 1}: ${JSON.stringify(answer).slice(0, 600)}`);
      assert.deepEqual(failedIn(c), []);
      await holds(answer, (blob) => x.bytes(blob));
      costs.push({ cpu: cost.cpu, wall: (performance.now() - began) / 1000 });
      await w.end();
    }
    const [cpu, wall] = [costs.map((c) => c.cpu), costs.map((c) => c.wall)];
    const { peak } = cost;
    t.diagnostic(
      `${isLocked() ? 'locked' : 'unlocked'}: ${TIMES} of ${TIMES}; processor ${median(cpu).toFixed(1)} s (most ${Math.max(...cpu).toFixed(1)}), ` +
        `in all ${median(wall).toFixed(1)} s, memory ${Math.round(peak)} MB`,
    );
    assert.ok(median(cpu) <= 20, 'more than 20 seconds of the processor');
    assert.ok(peak <= 300, 'more than 300 MB');
  });
