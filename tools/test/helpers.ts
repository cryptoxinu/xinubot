import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { parse } from 'yaml';
import { ROOT } from '../src/lib.ts';
import { inWholeRun, isTrialBranch } from '../src/skips.ts';

/**
 * Whether this is the checkout of a small trial. It has a `lane.yml` of its own, with the one job `try`, on a branch
 * `lane/try-…`, and the committed file is not there to be read. Both have to be so: on any other branch such a file is a
 * fault, and the tests of it have to be red.
 */
export function isSmallTrial(ref: string | undefined, laneFile: string): boolean {
  const { jobs = {} } = parse(laneFile) as { jobs?: Record<string, unknown> };
  return isTrialBranch(ref) && Object.keys(jobs).join() === 'try';
}
/** For the `skip` of a test about `lane.yml`. The whole run of a lane has the committed file and skips none. */
export const NO_LANE_FILE: string | false = isSmallTrial(
  process.env['GITHUB_REF'],
  readFileSync(join(ROOT, '.github/workflows/lane.yml'), 'utf8'),
)
  ? inWholeRun('a small trial has a lane.yml of its own')
  : false;

/** A folder that is gone when the test ends. */
export function scratchDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'xinu-tools-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The environment without anything of the person or hook that started the tests that could change git. */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const kept = Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('XINU_'));
  return { ...Object.fromEntries(kept), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...extra };
}

export const NOREPLY = 'tester@users.noreply.github.com';

export interface Repo {
  dir: string;
  git: (...args: string[]) => string;
  write: (path: string, content: string | Buffer) => void;
  /** Commits everything, ignored files too. */
  commit: (message: string, author?: string) => string;
}

export function scratchRepo(t: TestContext): Repo {
  const dir = scratchDir(t);
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: cleanEnv(), stdio: 'pipe' }).trim();
  git('init', '--quiet', '--initial-branch=main');
  git('config', 'user.name', 'Tester');
  git('config', 'user.email', NOREPLY);
  return {
    dir,
    git,
    write: (path, content) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    },
    commit: (message, author = NOREPLY) => {
      git('add', '--all', '--force');
      git('-c', `user.email=${author}`, 'commit', '--quiet', '--allow-empty', '-m', message);
      return git('rev-parse', 'HEAD');
    },
  };
}

export interface Run {
  status: number;
  output: string;
}

/** Runs one of the scripts in `tools/` and gives its exit code with everything it printed. */
export function runTool(script: string, args: readonly string[] = [], env = cleanEnv()): Run {
  const run = spawnSync(process.execPath, [join(ROOT, 'tools', script), ...args], { encoding: 'utf8', env });
  return { status: run.status ?? 1, output: run.stdout + run.stderr };
}

/** The same without blocking, for a script that talks to a server inside the test. */
export function runAsync(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<Run> {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, env, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({
        status: error === null ? 0 : typeof error.code === 'number' ? error.code : 1,
        output: stdout + stderr,
      });
    });
  });
}

// Everything below looks like a secret or like somebody's data, so it is put together here and never written out.

/** A token in the form of a code host, of no account. */
export const fakeKey = (): string => ['gh', 'p_', 'x7Kq2mVb9RtLw4Zs', 'N8cYf3HjD6gPa1TeUo5i'].join('');
export const PRIVATE_WORD = ['Zorb', 'latt'].join('');
export const PRIVATE_ADDRESS = ['zorb', ['corp-mail', 'io'].join('.')].join('@');
