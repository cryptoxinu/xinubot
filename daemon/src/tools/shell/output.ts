import { closeSync, openSync, readFileSync, readSync, rmSync } from 'node:fs';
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
    /** What the command was given out of the vault. It can have printed it. */
    input?: { value: Uint8Array; standIn: string };
  },
): Promise<Shown> {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } finally {
    rmSync(file, { force: true });
  }
  if (o.input !== undefined) raw = raw.replaceAll(new TextDecoder().decode(o.input.value), o.input.standIn);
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

const PART = 1 << 20;
/** Whether these bytes stand in a file, which is read piece by piece. */
export function isInFile(path: string, bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  const file = openSync(path, 'r');
  try {
    const part = Buffer.alloc(PART + bytes.length);
    let kept = 0;
    for (;;) {
      const read = readSync(file, part, kept, PART, null);
      if (read === 0) return false;
      const end = kept + read;
      if (part.subarray(0, end).includes(bytes)) return true;
      // The value can stand over the edge of two pieces.
      kept = Math.min(end, bytes.length - 1);
      part.copyWithin(0, end - kept, end);
    }
  } finally {
    closeSync(file);
  }
}
