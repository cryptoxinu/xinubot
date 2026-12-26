import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { FileRecord, Workspace } from '../../engine/workspace.ts';
import type { Redactor } from '../../ports.ts';
import { headOf, tailOf } from '../cut.ts';

const HEAD = 4000;
const TAIL = 10_000;

/** What the model reads of an output. */
export interface Shown {
  text: string;
  omittedBytes: number;
  /** Where all of it is, when a part is left out. */
  outputPath?: string;
}

/**
 * Takes the output of a job off the disk, and the secrets out of it before any of it is kept (rules 9 and 23). `name`:
 * of the file in `tmp/` that gets a long one.
 */
export async function takeOutput(
  file: string,
  o: {
    redactor: Redactor;
    workspaces: Workspace;
    runId: string;
    threadId: string;
    name: string;
    as: Pick<FileRecord, 'origin' | 'labels'>;
  },
): Promise<Shown> {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } finally {
    rmSync(file, { force: true });
  }
  const { text } = o.redactor.redact(raw, 'store', { thread: o.threadId });
  if (text.length <= HEAD + TAIL) return { text, omittedBytes: 0 };
  const [head, tail] = [headOf(text, HEAD), tailOf(text, TAIL)];
  const omittedBytes = Buffer.byteLength(text) - Buffer.byteLength(head) - Buffer.byteLength(tail);
  const relPath = join('tmp', o.name);
  const data = Buffer.from(text);
  // The job could have put anything under this name.
  await o.workspaces.write(o.runId, data, { relPath, ...o.as });
  return {
    text: `${head}\n[${omittedBytes} bytes are left out here]\n${tail}`,
    ...{ omittedBytes, outputPath: `../${relPath}` },
  };
}
