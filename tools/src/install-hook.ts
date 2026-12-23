import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { git } from './git.ts';
import { ROOT, isMain } from './lib.ts';

/**
 * Stands in the common git folder, so it is there on every branch and in every worktree. A branch that has no check
 * of its own cannot push from here.
 */
const HOOK = `#!/bin/sh
# Written by \`pnpm hooks:install\`.
check="$(git rev-parse --show-toplevel)/tools/hooks/pre-push"
if [ -x "$check" ]; then exec "$check" "$@"; fi
echo "This branch has no push check (tools/hooks/pre-push). Bring it up to date with main first." >&2
echo "Push stopped. Nothing was sent." >&2
exit 1
`;

export function installHook(repo: string): string {
  const folder = join(resolve(repo, git(repo, ['rev-parse', '--git-common-dir']).trim()), 'xinu-hooks');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'pre-push'), HOOK);
  chmodSync(join(folder, 'pre-push'), 0o755);
  git(repo, ['config', 'core.hooksPath', folder]);
  return folder;
}

if (isMain(import.meta.url)) {
  installHook(ROOT);
  console.log('hooks:install: the push check is on for this clone and its worktrees');
}
