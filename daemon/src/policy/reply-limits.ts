import { periodAt } from '../engine/periods.ts';
import { type Reader, findRun, readRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { Case } from './case.ts';
import { repliesPerDay } from './signed-items.ts';

// How many messages go out in a day of the owner by the rules alone, for all bots and accounts together (R-164, point 7).
// They are counted from the acts, inside the transaction that dispatches one more, so that two at once are never both the
// last one. Only what a bot began by itself counts: neither what the owner ordered in a run of their own, nor what a
// schedule sends that they set up (R-547, R-699, R-707). What they have signed a term for has the limits of its own.

const isMessage = ({ tool, operation }: { tool: string; operation: string }): boolean =>
  tool === 'draft_message' && operation === 'send';

/** Whether the owner's own words began a run: `isBegunByOwner`. */
type Began = (r: Reader, root: Run) => boolean;

/** Whether the owner set this work up: by hand or by a signature, or by telling a bot to in a run that they began. */
function isOwnersSchedule(r: Reader, { bot, slug }: { bot: string; slug: string }, began: Began): boolean {
  const row = r
    .prepare(
      `SELECT provenance, approved_version IS NOT NULL AND ifnull(authority ->> '$.by', 'free') IN ('signed', 'mandate') AS signed
       FROM automations WHERE bot = ? AND slug = ?`,
    )
    .get([bot, slug]);
  if (row === undefined) return false;
  if (row['provenance'] !== 'bot' || row['signed'] === 1) return true;
  // The change of the owner's files that made it names the run in which that was.
  const made = r
    .prepare(
      `SELECT c.run_id FROM home_paths p JOIN home_changes c ON c.n = p.n WHERE p.path = ? ORDER BY p.n LIMIT 1`,
    )
    .get([`bots/${bot}/automations/${slug}/automation.json`])?.['run_id'];
  const run = typeof made === 'string' ? findRun(r, made) : null;
  return run !== null && began(r, readRun(r, run.rootId));
}
/** Whether a bot began this work by itself. */
function isBotsOwn(r: Reader, run: Run, began: Began): boolean {
  const root = readRun(r, run.rootId);
  if (began(r, root)) return false;
  const { bot, automation: slug } = root;
  return slug === undefined || !isOwnersSchedule(r, { bot, slug }, began);
}

/** Whether the rules alone still let this message go today. Of anything else it says nothing against it. */
export function isWithinReplies({ t, a, now, run }: Case, began: Began): boolean {
  if (!isMessage(a) || !isBotsOwn(t, run, began)) return true;
  const day = periodAt(t, 'day', now);
  // Nobody knows what a day has seen on which the clock was set back.
  if (day.unsure !== null) return false;
  const gone = t
    .prepare(
      `SELECT run_id FROM actions WHERE tool = ? AND operation = ? AND authorised_by = 'policy'
         AND state IN ('dispatched', 'confirmed', 'unconfirmed') AND dispatched_at >= ? AND dispatched_at < ? AND id <> ?`,
    )
    .all([a.tool, a.operation, day.from, day.to, a.actionId ?? '']);
  const own = gone.filter((x) => {
    const by = findRun(t, String(x['run_id']));
    return by === null || isBotsOwn(t, by, began);
  });
  return own.length < repliesPerDay(t);
}
