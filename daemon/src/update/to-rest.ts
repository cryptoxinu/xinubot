import type { Reader } from '../engine/rows.ts';
import { againIn } from './state.ts';
import { ALL } from './taken.ts';

// What a way back has still to put to rest counts at once, whichever part is missing that does it (R-665).

/** `bot`: empty for all of them. */
export function isFeatureToRest(r: Reader, id: string, bot: string): boolean {
  const names = againIn(r).features ?? [];
  return names.some((name) => name === ALL || name === id || (bot !== '' && name === `${id}/${bot}`));
}
export const isAutomationToRest = (r: Reader, { bot, slug }: { bot: string; slug: string }): boolean =>
  (againIn(r).automations ?? []).some((name) => name === ALL || name.endsWith(` ${bot}/${slug}`));
