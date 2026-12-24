import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Limits, SandboxRunner } from '../../tools/shell/runner.ts';

/** Makes a picture small. Null when it is none, or when it cannot be done safely here. */
export type Shrink = (bytes: Uint8Array, side: number, signal: AbortSignal) => Promise<Uint8Array | null>;

const LIMITS: Limits = {
  ...{ timeoutMs: 10_000, outputBytes: 10_000, memoryBytes: 512 * 1024 ** 2 },
  ...{ processes: 8, writtenBytes: 16 * 1024 ** 2 },
};
/** More than this is no small picture, whatever wrote it. */
const MOST_OUT = 400_000;
const SIPS = '/usr/bin/sips';

/** What it is by its first bytes. A drawing in SVG is a program, so it is none of them. */
export function pictureType(b: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | 'ico' | null {
  const s = Buffer.from(b.subarray(0, 16)).toString('latin1');
  if (s.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (s.startsWith('\xff\xd8\xff')) return 'jpg';
  if (/^GIF8[79]a/.test(s)) return 'gif';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'webp';
  return s.startsWith('\0\0\x01\0') ? 'ico' : null;
}

/** With the program of macOS, in the sandbox of a job: a picture can be made to break whoever opens it. */
export const shrinkWith =
  (at: string, sandbox: () => SandboxRunner | null): Shrink =>
  async (bytes, side, signal) => {
    const runner = sandbox();
    const type = pictureType(bytes);
    if (type === null || runner === null || !(await runner.available())) return null;
    const made = join(at, randomUUID());
    await mkdir(made, { recursive: true, mode: 0o700 });
    try {
      const folder = await realpath(made);
      const inside = join(folder, 'in');
      await mkdir(inside, { mode: 0o700 });
      await writeFile(join(inside, `from.${type}`), bytes, { mode: 0o600 });
      const commandFile = join(folder, 'command');
      await writeFile(commandFile, `exec ${SIPS} -Z ${side} -s format png from.${type} --out to.png\n`);
      const reach = { readFiles: [], readRoots: [], writeRoots: [inside], noStart: [], noRead: [] };
      const env = { PATH: '/usr/bin:/bin', HOME: inside, TMPDIR: inside };
      const { status, exitCode } = await runner.run(
        { folder, commandFile, cwd: inside, reach, env, limits: LIMITS },
        signal,
      );
      if (status !== 'exited' || exitCode !== 0) return null;
      const small = await readFile(join(inside, 'to.png'));
      return pictureType(small) === 'png' && small.length <= MOST_OUT ? small : null;
    } finally {
      await rm(made, { recursive: true, force: true });
    }
  };
