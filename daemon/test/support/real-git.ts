import { execFileSync } from 'node:child_process';

/** The real git, which reads nothing of the machine it runs on. */
export const gitIn = (dir: string, ...args: string[]): string => git(dir, args);
/** Puts what a pack holds into the repository, each object by itself. */
export const unpackIn = (dir: string, pack: Uint8Array): string => git(dir, ['unpack-objects', '-q'], pack);

function git(dir: string, args: string[], input?: Uint8Array): string {
  const env = {
    ...{ PATH: process.env['PATH'], HOME: dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    ...{ GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.example', GIT_COMMITTER_NAME: 'A' },
    GIT_COMMITTER_EMAIL: 'a@b.example',
  };
  return execFileSync('git', args, {
    cwd: dir,
    env,
    encoding: 'utf8',
    ...(input === undefined ? {} : { input }),
  }).trim();
}
