import type { Reader } from '../engine/rows.ts';
import type { Automation, AutomationId } from './automation.ts';
import type { Occurrence } from './rows.ts';

// A run that waits for a word of the owner holds up nothing but itself: the next firing works beside it, in a talk of its
// own, and the owner may still answer the first (R-707).

/** So many of one automation may wait for the owner side by side. The next one waits for its turn. */
const MOST = 20;
/** Of a run `r`: it waits for an answer, and holds nothing that another one needs. */
const ASKS = `ifnull(r.state = 'needs_owner' AND r.needs IN ('approval', 'question', 'draft_review'), 0)`;
const RUNNING = 'FROM occurrences b LEFT JOIN runs r ON r.id = b.run_id WHERE';

/** Of an automation, or of a firing, `x`: the next one waits until one of it has ended. */
export const isBusy = (x: string): string => {
  const its = `b.bot = ${x}.bot AND b.automation = ${x}.automation`;
  return `(EXISTS (SELECT 1 ${RUNNING} ${its}
      AND (b.state = 'running' AND NOT ${ASKS} OR b.state = 'due' AND b.started_at IS NOT NULL))
    OR (SELECT count(*) ${RUNNING} ${its} AND b.state = 'running') >= ${MOST})`;
};
export const isAtWork = (r: Reader, { bot, slug }: AutomationId): boolean =>
  r
    .prepare(`SELECT 1 AS n FROM (SELECT ? AS bot, ? AS automation) x WHERE ${isBusy('x')}`)
    .get([bot, slug]) !== undefined;

/** Whether a run stands in this talk and asks, so that nothing else can begin there. */
export const isTaken = (r: Reader, threadId: string): boolean =>
  r.prepare(`SELECT 1 AS n FROM runs r WHERE r.thread_id = ? AND ${ASKS} LIMIT 1`).get([threadId]) !==
  undefined;
/** The talks in which this automation has worked and nothing is at work now, the newest first. */
export const freeTalks = (r: Reader, { bot, slug }: AutomationId): string[] =>
  r
    .prepare(
      `SELECT r.thread_id AS id FROM runs r WHERE r.bot = ? AND r.automation = ? AND r.source = 'automation'
         AND r.thread_id NOT IN (SELECT thread_id FROM runs WHERE state IN ('queued', 'running', 'needs_owner'))
       GROUP BY r.thread_id ORDER BY max(r.id) DESC`,
    )
    .all([bot, slug])
    .map((row) => String(row['id']));

/** A later firing has begun meanwhile, and what its check remembers is newer. */
export const isOvertaken = (r: Reader, { id }: Pick<Occurrence, 'id'>): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM occurrences o JOIN occurrences b ON b.bot = o.bot AND b.automation = o.automation
       WHERE o.id = ? AND b.started_at > o.started_at LIMIT 1`,
    )
    .get([id]) !== undefined;

/** Why the run of an earlier firing has ended: a newer one asks. */
export const NEWER = 'newer';
/**
 * The runs whose question a newer one has taken over. A clock brings the same matter each time, so the last of what it asks a
 * yes for counts, and so does its last question. What came by itself, as a mail does, is each time a matter of its own. A
 * question has no end, so the oldest one makes room when there is none left: a routine never stands still for good.
 */
export function overtakenAsks(
  r: Reader,
  triggerOf: (id: AutomationId) => Automation['trigger'] | undefined,
): string[] {
  const asking = r
    .prepare(
      `SELECT b.bot, b.automation, b.run_id, r.needs ${RUNNING} b.state = 'running' AND ${ASKS}
       ORDER BY b.bot, b.automation, b.due_at, b.id`,
    )
    .all([])
    .map((x) => ({
      ...{ bot: String(x['bot']), slug: String(x['automation']) },
      ...{ runId: String(x['run_id']), needs: String(x['needs']) },
    }));
  return asking
    .filter((x, i) => {
      const later = asking.slice(i + 1).filter((y) => y.bot === x.bot && y.slug === x.slug);
      if (later.length >= MOST - 1 && x.needs === 'question') return true;
      return later.some((y) => y.needs === x.needs) && triggerOf(x)?.kind === 'cron';
    })
    .map((x) => x.runId);
}
