/** The steps of each act that a test can stop at. L70a and L34 add the acts that they build. */
export const ACTS = {
  start: ['guard', 'helper', 'restore', 'store', 'wire', 'reconcile', 'serve', 'work'],
} as const;
export type Act = keyof typeof ACTS;

/** The options with which a daemon kills itself the moment it has logged the end of this step, and does nothing after. */
export function interruptAt<A extends Act>(act: A, step: (typeof ACTS)[A][number]): string[] {
  const hook = `
    import { writeSync } from 'node:fs';
    process.stderr.write = (line) => {
      writeSync(2, line);
      if (!line.includes('"event":"${act}.step","step":"${step}"')) return true;
      process.kill(process.pid, 'SIGKILL');
      for (;;);
    };`;
  return ['--import', `data:text/javascript,${encodeURIComponent(hook)}`];
}
