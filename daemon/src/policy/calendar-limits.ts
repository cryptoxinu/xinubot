import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Case } from './case.ts';

// How many changes of the owner's own calendar go without a question (R-608). They are counted from the acts, inside the
// transaction that dispatches one more, so that no helper and no second run beside this one gets past them.

/** For one request with everybody who helps with it, and for a day of the owner. */
const A_REQUEST = 5;
const A_DAY = 20;
/** What the owner allows with full access, attended or not. */
const WITH_ACCESS_A_DAY = 100;

const CHANGES: ReadonlySet<string> = new Set(['create', 'update', 'delete']);
export const changesCalendar = ({ tool, operation }: { tool: string; operation: string }): boolean =>
  tool === 'calendar' && CHANGES.has(operation);

function doneUnasked({ t, a, run, now }: Case): { request: number; day: number } {
  const { from, to } = dayOf(now, ownerZone(t));
  const row = t
    .prepare(
      `SELECT count(*) FILTER (WHERE r.root_id = :root) AS request,
         count(*) FILTER (WHERE a.dispatched_at >= :from AND a.dispatched_at < :to) AS day
       FROM actions a JOIN runs r ON r.id = a.run_id
       WHERE a.tool = 'calendar' AND a.operation IN ('create', 'update', 'delete') AND a.authorised_by = 'policy'
         AND a.state IN ('dispatched', 'confirmed', 'unconfirmed') AND a.id <> :id`,
    )
    .get({ root: run.rootId, from, to, id: a.actionId ?? '' });
  return { request: Number(row?.['request']), day: Number(row?.['day']) };
}

/** Whether this change is one of the few that need no word of the owner. Of anything else it says nothing against it. */
export function isOfFew(c: Case): boolean {
  if (!changesCalendar(c.a)) return true;
  const { request, day } = doneUnasked(c);
  return request < A_REQUEST && day < A_DAY;
}
/** Whether full access still lets this change go today. */
export const isWithinDay = (c: Case): boolean =>
  !changesCalendar(c.a) || doneUnasked(c).day < WITH_ACCESS_A_DAY;
