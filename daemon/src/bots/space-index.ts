import type { Reader } from '../engine/rows.ts';
import { textTokens } from '../prompt/estimate.ts';
import { type SPACES, SPACE_NAMES } from './names.ts';
import type { HomeRepo } from './home-repo.ts';
import type { Roster } from './roster.ts';
import { isRoleFromOutside } from './text-origin.ts';

/** The part of the prompt has 100, and its title takes the rest. */
const MAX_TOKENS = 90;

/**
 * The name of the space and the bots that work there, for the prompt of each of them: the primary one, then the others
 * by their last run. As many names as fit come first, then what each is for, in the same order. A line of purpose that
 * came from outside is no word of ours, and stands in no prompt of another bot.
 */
export function spaceIndex(r: Reader, home: HomeRepo, roster: Roster, space: string): string {
  const bots = roster
    .all(r)
    .filter((b) => b.state === 'active' && b.rights.spaces.includes(space))
    .map((b) => ({
      slug: b.slug,
      role: isRoleFromOutside(r, home, b.slug, b.file?.role ?? '') ? 'from a recipe' : (b.file?.role ?? ''),
      primary: b.rights.primary,
      at: lastRun(r, b.slug, space),
    }))
    .sort((a, b) => Number(b.primary) - Number(a.primary) || b.at - a.at || (a.slug < b.slug ? -1 : 1));
  const line = (names: number, roles: number): string => {
    const shown = bots
      .slice(0, names)
      .map((b, i) => (i < roles && b.role !== '' ? `${b.slug} (${b.role})` : b.slug));
    const rest = bots.length - names;
    const list = rest === 0 ? shown.join(', ') : `${shown.join(', ')} and ${rest} more`;
    return `${SPACE_NAMES[space as (typeof SPACES)[number]]}. Bots here: ${list}`;
  };
  const fits = (names: number, roles: number): boolean => textTokens(line(names, roles)) <= MAX_TOKENS;
  let names = bots.length;
  while (names > 0 && !fits(names, 0)) names--;
  let roles = names;
  while (roles > 0 && !fits(names, roles)) roles--;
  return line(names, roles);
}

/** Runs are numbered by their time, and the index of a bot leads to the last one without reading the others. */
const lastRun = (r: Reader, bot: string, space: string): number =>
  Number(
    r
      .prepare(
        'SELECT created_at AS at FROM runs WHERE bot = ? AND space = ? ORDER BY created_at DESC LIMIT 1',
      )
      .get([bot, space])?.['at'] ?? 0,
  );
