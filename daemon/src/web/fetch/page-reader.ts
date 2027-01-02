import { type ExtractAnswer, type ExtractJob, MOST_TEXT } from './extract-job.ts';
import { decoded } from './decode.ts';
import { NoSelector, readHtml } from './readable.ts';

/**
 * A program of its own that reads one page after the other: what a page breaks here is this program and nothing else.
 * On stdin comes a line with the job and then the bytes of the page; on stdout goes one line for each. It ends with its
 * stdin. On a Mac it runs in the sandbox, without network, files and further programs (`page-process.ts`).
 */
const LINE_END = 10;

async function answer({ kind, charset, url, select }: ExtractJob, bytes: Uint8Array): Promise<ExtractAnswer> {
  try {
    if (kind === 'html') return { read: readHtml(decoded(bytes, charset), url, select) };
    // Loaded with the first PDF, for it is large.
    const { readPdf } = await import('./pdf.ts');
    return { read: await readPdf(bytes) };
  } catch (e) {
    if (e instanceof NoSelector) return { failed: 'no_selector' };
    return { failed: e instanceof Error && e.message === 'too many elements' ? 'too_large' : 'broken' };
  }
}
const say = (a: (ExtractAnswer & { id: string }) | { ready: true }): void =>
  void process.stdout.write(`${JSON.stringify(a)}\n`);

say({ ready: true });
let waiting: Buffer[] = [];
let size = 0;
let job: ExtractJob | null = null;
for await (const chunk of process.stdin) {
  waiting.push(chunk as Buffer);
  size += (chunk as Buffer).length;
  if (job === null) {
    const start = Buffer.concat(waiting);
    const at = start.indexOf(LINE_END);
    if (at < 0) continue;
    job = JSON.parse(start.subarray(0, at).toString('utf8')) as ExtractJob;
    waiting = [start.subarray(at + 1)];
    size -= at + 1;
  }
  // The next job comes only after the answer, so nothing stands behind these bytes.
  if (size < job.size) continue;
  const { id } = job;
  const a = await answer(job, Uint8Array.from(Buffer.concat(waiting)));
  [waiting, size, job] = [[], 0, null];
  say('read' in a ? { id, read: { ...a.read, text: a.read.text.slice(0, MOST_TEXT + 1) } } : { ...a, id });
}
