import { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { onEnd } from './on-end.ts';

/**
 * Puts something else in the place of a function of Node, for all that is loaded, until the test ends or the function that
 * this returns is called. `of`: the default export of its module.
 */
export function instead<M extends object, K extends keyof M>(
  t: TestContext,
  of: M,
  name: K,
  does: (real: M[K]) => M[K],
): () => void {
  const real = of[name];
  const put = (fn: M[K]): void => {
    of[name] = fn;
    syncBuiltinESMExports();
  };
  const back = (): void => put(real);
  put(does(real));
  onEnd(t, back);
  return back;
}
export const failsWith = (code: string): Error =>
  Object.assign(new Error(`${code}, says the test`), { code });

/** Whether the program of a try-out runs on a copy in this data folder. */
export const tryRuns = (root: string): boolean =>
  execFileSync('ps', ['-axww', '-o', 'stat=,args='], { encoding: 'utf8' })
    .split('\n')
    .some(
      (line) => !/^\s*Z/.test(line) && line.includes(join(root, 'try/')) && line.trim().endsWith(' --try'),
    );
