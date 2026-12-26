import { registerSystemJob } from '../engine/registry.ts';

/**
 * What sets a step off: a look at the facts of each file that is followed, once a minute. This is the one place that the
 * `file` trigger of L19b takes over: it calls `look` when such a file changed, and nothing else here changes.
 */
export function whenASheetChanges(look: () => Promise<void>): void {
  registerSystemJob('sheet-links.look', 'every@1m', look);
}
