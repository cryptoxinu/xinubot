import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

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
