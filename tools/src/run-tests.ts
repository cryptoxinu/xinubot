import { spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT, isMain } from './lib.ts';

export const PACKAGES = ['proto', 'daemon', 'cli', 'evals', 'tools'] as const;

/** The test files to run. Throws when a package, or the area asked for, has none. */
export function selectTests(root: string, o: { area?: string; package?: string }): string[] {
  const packages = o.package === undefined ? PACKAGES : PACKAGES.filter((p) => p === o.package);
  if (packages.length === 0) throw new Error(`no package named ${o.package}`);
  if (o.area !== undefined && !/^[a-z0-9-]+$/.test(o.area)) throw new Error('not a valid area name');
  const files: string[] = [];
  for (const p of packages) {
    const found = globSync(`${p}/test/${o.area ?? '**'}/**/*.test.ts`, { cwd: root });
    if (o.area === undefined && found.length === 0) throw new Error(`package ${p} has no test`);
    files.push(...found);
  }
  if (files.length === 0) throw new Error(`no test in the area ${o.area}`);
  return [...new Set(files)].sort();
}

/** Runs the files with an empty temporary directory of their own; anything left in it is a failure. */
export function runTests(root: string, files: readonly string[]): number {
  const scratch = mkdtempSync(join(tmpdir(), 'xinu-tests-'));
  try {
    const run = spawnSync(process.execPath, ['--test', ...files], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, TMPDIR: scratch, NODE_DISABLE_COMPILE_CACHE: '1' },
    });
    const left = readdirSync(scratch);
    if (left.length > 0) {
      console.error(`tests left files behind: ${left.join(', ')}`);
      return 1;
    }
    return run.status ?? 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { area: { type: 'string' }, package: { type: 'string' } } });
  process.exitCode = runTests(ROOT, selectTests(ROOT, values));
}
