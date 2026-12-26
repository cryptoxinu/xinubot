import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../git.ts';

/** Needs no package, since the job that signs a release installs none and asks for the notes of all versions. */
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

const partsOf = (version: string): number[] => (VERSION.exec(version) ?? []).slice(1).map(Number);
/** The newest first. */
export function byVersion(a: string, b: string): number {
  const [x, y] = [partsOf(a), partsOf(b)];
  const at = x.findIndex((n, i) => n !== y[i]);
  return at < 0 ? 0 : (y[at] ?? 0) - (x[at] ?? 0);
}

export const releasesIn = (root: string): string[] =>
  existsSync(join(root, 'releases'))
    ? readdirSync(join(root, 'releases'))
        .filter((name) => VERSION.test(name))
        .sort(byVersion)
    : [];

/** Those whose own program can be built again. One that was let go on its way (`pnpm release anew`) is kept without a tag. */
export function buildable(root: string): string[] {
  const tags = new Set(git(root, ['tag', '--list', 'mac-v*']).split('\n'));
  return releasesIn(root).filter((version) => tags.has(`mac-v${version}`));
}
