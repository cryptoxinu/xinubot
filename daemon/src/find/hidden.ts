import { execFile } from 'node:child_process';
import { join, relative } from 'node:path';

/** The numbers with which the system marks each of these paths. It fails when one of them cannot be looked at. */
export type FlagsOf = (paths: readonly string[]) => Promise<number[]>;

const PROGRAM = '/usr/bin/stat';
const TIMEOUT_MS = 1_000;
/** `UF_HIDDEN`: the Finder shows no such file, and nothing in such a folder. Node tells nobody of it. */
const HIDDEN = 0x8000;

/** Only macOS has these marks. */
const flagsOnMac: FlagsOf = (paths) =>
  process.platform !== 'darwin'
    ? Promise.resolve(paths.map(() => 0))
    : new Promise((resolve, reject) => {
        execFile(PROGRAM, ['-f', '%Of', ...paths], { env: {}, timeout: TIMEOUT_MS }, (e, out) => {
          const all = out.split('\n').slice(0, -1);
          if (e === null && all.length === paths.length) resolve(all.map((line) => Number.parseInt(line, 8)));
          else reject(new Error('the marks of a file cannot be read', { cause: e }));
        });
      });

/**
 * Those of these files that the Finder does not show, by their own mark or that of a folder around them below `root`. One
 * whose marks cannot be read counts as hidden.
 */
export async function hiddenOf(
  root: string,
  files: readonly string[],
  flagsOf: FlagsOf = flagsOnMac,
): Promise<ReadonlySet<string>> {
  const partsOf = (file: string): string[] => {
    const names = relative(root, file).split('/');
    return names.map((_, n) => join(root, ...names.slice(0, n + 1)));
  };
  const paths = [...new Set(files.flatMap(partsOf))];
  if (paths.length === 0) return new Set();
  const marked = new Set<string>();
  const note = (path: string, flags: number): void => {
    // What is no number is no answer.
    if (Number.isNaN(flags) || (flags & HIDDEN) !== 0) marked.add(path);
  };
  try {
    for (const [n, flags] of (await flagsOf(paths)).entries()) note(paths[n] ?? '', flags);
  } catch {
    // One of them is gone meanwhile, so each is asked by itself.
    for (const path of paths) note(path, (await flagsOf([path]).catch(() => []))[0] ?? Number.NaN);
  }
  return new Set(files.filter((file) => partsOf(file).some((path) => marked.has(path))));
}
