import type { TestContext } from 'node:test';
import { WORK } from '../../src/desk/work-open.ts';

/** For one test the bot has no work in a Mac of its own: what comes with a skill or a plug-in runs nowhere. */
export function closedWork(t: TestContext): void {
  const was = WORK.open;
  t.after(() => {
    WORK.open = was;
  });
  WORK.open = false;
}
