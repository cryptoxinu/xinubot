import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { openOf } from '../../src/store/index.ts';
import { type TempStore, NO_LABELS, typed } from './temp-store.ts';

export const FILES = 2000;
const FILE_BYTES = 512 * 1024;
export const ROWS = 200_000;

/** Loaded before a daemon as a process, which then says how long its main thread was away. */
export const WATCH = new URL('./loop-watch.ts', import.meta.url).href;
/** By the clock, on a computer that is quiet: one where a process that does nothing is never away for as long as this. */
export const QUIET_MS = 50;

interface Loop {
  longestMs: number;
  workMs: number;
  rssMb: number;
}
export const loopsIn = (lines: string[]): Loop[] =>
  lines.filter((l) => l.startsWith('{"event":"loop"')).map((l) => JSON.parse(l) as Loop);
/** A process beside the daemon that does nothing: how long it is away is the doing of the computer. */
export function idler(t: TestContext): () => Loop[] {
  const p = spawn(process.execPath, [`--import=${WATCH}`, '-e', 'setInterval(() => undefined, 1e6)'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  t.after(() => p.kill());
  let said = '';
  p.stderr.on('data', (d) => (said += String(d)));
  return () => loopsIn(said.split('\n').slice(0, -1));
}

/** Messages of a few hundred letters with their index, and files of random bytes that messages name. */
export async function fillYear(s: TempStore, thread: string): Promise<void> {
  const files: string[] = [];
  for (let n = 0; n < FILES; n++) {
    const bytes = randomBytes(FILE_BYTES);
    const { sha256 } = await s.blobs.put(
      (async function* () {
        yield await Promise.resolve(bytes);
      })(),
      { mediaType: 'image/png', origin: 'owner', labels: NO_LABELS, maxBytes: FILE_BYTES },
    );
    files.push(sha256);
  }
  s.store.tx((t) => {
    for (const sha of files) s.blobs.addRef(t, sha);
    const { db } = openOf(t);
    const add = db.prepare(
      `INSERT INTO messages (id, thread_id, role, blocks, source, origin, created_at)
       VALUES (?, ?, 'owner', ?, 'owner', 'owner', ?)`,
    );
    const index = db.prepare('INSERT INTO messages_fts (id, text) VALUES (?, ?)');
    for (let n = 0; n < ROWS; n++) {
      const id = `msg_${String(n).padStart(26, '0')}`;
      const text = `${n} ${randomBytes(120)
        .toString('hex')
        .replaceAll(/(.{7})/g, '$1 ')}`;
      const blob = files[n];
      const file = { type: 'attachment', blob, mediaType: 'image/png', name: 'a.png', size: FILE_BYTES };
      const blocks = [...typed(text), ...(blob === undefined ? [] : [{ ...file, inputKind: 'attached' }])];
      add.run([id, thread, JSON.stringify(blocks), n]);
      index.run([id, text]);
    }
  });
  s.close();
}
export const sizeOf = (folder: string): number =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .reduce((n, f) => n + statSync(join(f.parentPath, f.name)).size, 0);
export const mb = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`;
export const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
