import { execFileSync } from 'node:child_process';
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

/** Successful approvals include withdrawn builds. Public CI never gets private storage access. */
export function publishedTags(root: string): Set<string> {
  if (releasesIn(root).length === 0) return new Set();
  const published = execFileSync(
    'gh',
    [
      'api',
      '--paginate',
      'repos/{owner}/{repo}/actions/workflows/release-offer.yml/runs?per_page=100',
      '--jq',
      '.workflow_runs[] | select(.event == "workflow_dispatch" and .conclusion == "success") | .head_branch',
    ],
    { cwd: root, encoding: 'utf8' },
  );
  return new Set(published.split('\n'));
}

/** A signed draft already has a tag. Only an approved build could be the build an owner is coming from. */
export function buildable(root: string, published: ReadonlySet<string>): string[] {
  const tags = new Set(git(root, ['tag', '--list', 'mac-v*']).split('\n'));
  return releasesIn(root).filter((v) => tags.has(`mac-v${v}`) && published.has(`mac-v${v}`));
}
