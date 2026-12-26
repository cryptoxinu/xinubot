import { parentPort, workerData } from 'node:worker_threads';
import { XinuError } from '../errors.ts';
import { sentence } from '../host.ts';
import { rehearseIn } from './rehearsal.ts';

/** The thread of one test of a backup. It answers once: with the report, or with what stopped it. */
const { root } = workerData as { root: string };
try {
  parentPort?.postMessage({ report: await rehearseIn(root) });
} catch (e) {
  // Its own sentence or only the kind of the error: the message of another one could hold content.
  const { code, details } = e instanceof XinuError ? e : { code: 'tool_failed', details: undefined };
  parentPort?.postMessage({ error: { code, message: sentence(e), details } });
}
