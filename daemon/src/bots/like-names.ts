import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { MAX_NAME } from './bot-file.ts';
import { likeness } from './likeness.ts';
import type { Roster } from './roster.ts';

/** What the other bots are called, and whose name or short name each is, by its likeness. */
function takenNames(r: Reader, roster: Roster, but: string): Map<string, string> {
  const others = new Map<string, string>();
  for (const b of roster.all(r)) {
    if (b.slug === but) continue;
    for (const taken of [b.slug, b.file?.name ?? b.slug]) others.set(likeness(taken), b.slug);
  }
  return others;
}

/**
 * Refuses a name that somebody could take for that of another bot, or for its short name, and says one that is free. A
 * bot from a file could otherwise call itself as the one the owner trusts.
 */
export function requireOwnName(r: Reader, roster: Roster, slug: string, name: string): void {
  requireFree(takenNames(r, roster, slug), { field: 'name', said: name, most: MAX_NAME, gap: ' ' });
}
/** The same for the short name of a new bot, which stands wherever another bot reads of it. */
export function requireOwnSlug(r: Reader, roster: Roster, slug: string): void {
  requireFree(takenNames(r, roster, slug), { field: 'slug', said: slug, most: MAX_SLUG, gap: '-' });
}
/** Whether no other bot has this short name, or one that looks like it. */
export const isFreeSlug = (r: Reader, roster: Roster, slug: string): boolean =>
  !takenNames(r, roster, slug).has(likeness(slug));
const MAX_SLUG = 64;

function requireFree(
  taken: ReadonlyMap<string, string>,
  { field, said, most, gap }: { field: string; said: string; most: number; gap: string },
): void {
  const other = taken.get(likeness(said));
  if (other === undefined) return;
  let proposed = said;
  for (let n = 2; taken.has(likeness(proposed)); n++) {
    const end = `${gap}${n}`;
    proposed = `${[...said].slice(0, most - end.length).join('')}${end}`;
  }
  throw new XinuError('conflict', `the bot ${other} has this name or one that looks like it`, {
    ...{ reason: 'name_in_use', field, bot: other, proposed },
  });
}
