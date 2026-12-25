import { spawnSync } from 'node:child_process';

/**
 * What anybody on this computer can read of one process: its arguments, and on a Mac its environment. It says only whether
 * something is in there. The text itself stays here, and no other process is read, so a test that fails prints no list of
 * processes with what they were given.
 */
export function shownOf(pid: number): (words: string) => boolean {
  const options = process.platform === 'darwin' ? '-Eww' : '-ww';
  const { stdout } = spawnSync('/bin/ps', [options, '-o', 'command=', '-p', String(pid)], {
    encoding: 'utf8',
  });
  return (words) => stdout.includes(words);
}

/** The numbers of the processes that this one has started. */
export function childrenOf(pid: number): number[] {
  const { stdout } = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' });
  return stdout.split('\n').filter(Boolean).map(Number);
}
