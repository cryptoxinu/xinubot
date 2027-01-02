import type { Tx } from '../store/index.ts';
import type { Holds } from './holds.ts';
import { findAutomation } from './rows.ts';
import type { Versions } from './versions.ts';

/**
 * What the owner had switched off or paused, and what was held as the work of a strange device, in the data that a way
 * back has put aside (R-542). `name` is a word of `RESTS` in `update/taken.ts` with `<bot>/<slug>`.
 */
export function restsAgain(
  t: Tx,
  { versions, holds }: { versions: Pick<Versions, 'disable'>; holds: Pick<Holds, 'add'> },
  name: string,
): void {
  const [word = '', what = ''] = name.split(' ');
  const [bot = '', slug = ''] = what.split('/');
  const id = { bot, slug };
  if (findAutomation(t, id) === null) return;
  if (word === 'off') versions.disable(t, id, 'disabled');
  else holds.add(t, id, word);
}
