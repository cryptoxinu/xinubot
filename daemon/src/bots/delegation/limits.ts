import type { Mode } from '@xinu/proto';
import { depthOf, isBelow } from '../../engine/links.ts';
import { strictest } from '../../engine/planner.ts';
import { type Reader, isActive, runsWhere } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { modeOf } from '../../policy/settings.ts';
import type { Bot, Roster } from '../roster.ts';

/** Contracts, section 11. What a bot asks and what it splits off count together. `guests`: called into one talk at once. */
export const MOST = { atOnce: 3, guests: 2, inAll: 6, handedOn: 6 } as const;

/**
 * What this run may begin is over: at this moment, or for good (rule 1). Long work begins as many in each of its legs
 * (L87); how many are at work at once is counted over all of them.
 */
export function requireRoom(r: Reader, run: Pick<Run, 'id' | 'rootId' | 'leg'>): void {
  const all = runsWhere(r, 'root_id = ?', [run.rootId]).filter(isBelow);
  const { leg } = run;
  const isOfLeg = r.prepare('SELECT 1 AS n FROM steps WHERE id = ? AND run_id = ? AND leg = ?');
  const counted =
    leg === undefined
      ? all
      : all.filter((x) => x.linkStep !== undefined && isOfLeg.get([x.linkStep, run.id, leg]) !== undefined);
  if (counted.length >= MOST.inAll)
    throw new XinuError(
      'lease_limit',
      leg === undefined
        ? `this work has begun ${MOST.inAll} others already, which is all it may; do the rest yourself (reason root_total)`
        : `this stretch of the work has begun ${MOST.inAll} others already, which is all it may; do what is next yourself (reason leg_total)`,
      { reason: leg === undefined ? 'root_total' : 'leg_total' },
    );
  const ids = all.filter((x) => isActive(x.state)).map((x) => x.id);
  if (ids.length >= MOST.atOnce)
    throw new XinuError(
      'lease_limit',
      `${ids.length} are at work for you already: ${ids.join(', ')}; go on when one of them has ended, or stop one`,
      { running: ids },
    );
}
/** A task runs on its own money, so the number of them has an end of its own. */
export function requireTaskRoom(r: Reader, run: Pick<Run, 'rootId'>): void {
  const given = r.prepare('SELECT count(*) AS n FROM tasks WHERE root_run_id = ?').get([run.rootId])?.['n'];
  if (Number(given) >= MOST.handedOn)
    throw new XinuError(
      'lease_limit',
      `this work has handed on ${MOST.handedOn} tasks already, which is all it may (reason root_total)`,
      { reason: 'root_total' },
    );
}

/** The gate of the executor says it first. This holds for whoever calls the port. */
export function requireTop(run: Pick<Run, 'link' | 'parentId'>): void {
  if (depthOf(run) === 1)
    throw new XinuError('policy_blocked', 'work that was given away is not given on (reason depth)', {
      reason: 'depth',
    });
}

/**
 * The bot that something is given to: at work, and in that space. `own`: the space of the one that gives it. Who works in
 * another one is not told.
 */
export function requireBot(r: Reader, roster: Roster, slug: string, space: string, own = space): Bot {
  const bot = roster.find(r, slug);
  if (bot === null) {
    const known = roster
      .all(r)
      .filter((b) => b.state === 'active' && b.rights.spaces.includes(space))
      .map((b) => b.slug);
    const named = /^[a-z0-9-]{1,64}$/.test(slug) ? slug : 'of that name';
    const where = space === own ? `; here are: ${known.join(', ')}` : ` in ${space}`;
    throw new XinuError('invalid_argument', `there is no bot ${named}${where}`, { field: 'bot' });
  }
  if (bot.state === 'archived')
    throw new XinuError('conflict', `${slug} is put away (reason archived)`, { reason: 'archived' });
  if (bot.state !== 'active' || !bot.rights.spaces.includes(space))
    throw new XinuError('policy_blocked', `${slug} does not work in ${space} (reason space)`, {
      reason: 'space',
    });
  return bot;
}
export const cycle = (what: string): XinuError =>
  new XinuError('policy_blocked', `${what} (reason cycle)`, { reason: 'cycle' });

/** The strictest of all that led to it, and never more than `ask` (rule 7). */
export const modeBelow = (r: Reader, above: Mode, bot: string): Mode =>
  strictest(strictest(above, modeOf(r, bot)), 'ask');
