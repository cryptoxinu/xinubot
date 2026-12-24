import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FileRecord, Workspace } from '../../engine/workspace.ts';
import type { Redactor } from '../../ports.ts';
import { headOf, tailOf } from '../cut.ts';
import { sha256 } from '../files/hash.ts';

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
  const { text } = o.redactor.redact(raw, 'store');
  if (text.length <= HEAD + TAIL) return { text, omittedBytes: 0 };
  const [head, tail] = [headOf(text, HEAD), tailOf(text, TAIL)];
  const omittedBytes = Buffer.byteLength(text) - Buffer.byteLength(head) - Buffer.byteLength(tail);
  const relPath = join('tmp', o.name);
  const data = Buffer.from(text);
  o.workspaces.note(o.runId, { relPath, sha256: sha256(data), ...o.as });
  writeFileSync(join(await o.workspaces.open(o.runId), relPath), data, { mode: 0o600 });
  return {
    text: `${head}\n[${omittedBytes} bytes are left out here]\n${tail}`,
    ...{ omittedBytes, outputPath: `../${relPath}` },
  };
}
