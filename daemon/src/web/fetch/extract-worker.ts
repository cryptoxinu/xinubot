import { parentPort } from 'node:worker_threads';
import { decoded } from './decode.ts';
import type { ExtractAnswer, ExtractJob } from './extract-job.ts';
import { readHtml } from './readable.ts';

/** Reads one page after the other, away from the daemon: what a page breaks here is this worker and nothing else. */
parentPort?.on('message', (job: ExtractJob) => {
  void answer(job).then((a) => parentPort?.postMessage(a));
});

async function answer({ id, kind, bytes, charset, url }: ExtractJob): Promise<ExtractAnswer> {
  try {
    if (kind === 'html') return { id, read: readHtml(decoded(bytes, charset), url) };
    // Loaded with the first PDF, for it is large.
    const { readPdf } = await import('./pdf.ts');
    return { id, read: await readPdf(bytes) };
  } catch (e) {
    return { id, failed: e instanceof Error ? e.name : 'Error' };
  }
}
