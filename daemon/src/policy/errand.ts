import type { JsonObject, Subject } from '@xinu/proto';
import { readRun } from '../engine/rows.ts';
import type { Case } from './case.ts';
import { sameJson } from './case.ts';
import { checkGrant, readGrant } from './grants.ts';
import { isConnected, isSpokenOf, siteKey } from './named-sites.ts';
import { doubtOf, hasOwnersWord, isBegunByOwner } from './steps.ts';
import { isTold, ownText } from './told.ts';

/** The one tool that looks something up on a site by pressing and typing. */
const TOOL = 'browser';
const OPERATION = 'act';
/** Of told texts, to one site in one task. What is more is judged like any other text. */
const MOST_TOLD = 512;

/**
 * What stands for the owner's yes to looking things up on a site in this task (R-540). What they wrote of a site is no yes
 * here: whether their words send a bot there is answered by `ownerOrder` alone (R-713).
 */
export type Yes = 'account' | 'granted' | 'ordered';
export interface Errand {
  origin: string;
  /** Null: nobody has said yes for this site yet. */
  yes: Yes | null;
  /** The owner has said no to the question in this task, and has written nothing since. */
  isRefused: boolean;
  /** Text for a field, and no press. */
  isText: boolean;
}

/** What a grant for looking things up names: the site. The class of an act is code's word, never the page's. */
export function siteOfLookup(target: JsonObject): Subject[] {
  const { class: is, origin } = target;
  if (is !== 'lookup' || typeof origin !== 'string' || !origin.startsWith('https://')) return [];
  return [{ kind: 'site', origin }];
}

/**
 * Whether this only looks something up on a site, and whether the owner's yes for the task is there. Null for whatever
 * is judged as before: another act, a text that the owner did not give, a run in which a command line or a device that is
 * not theirs had a word. What a device began that was removed since rests on no word of it (R-578), and work of a mandate
 * is answered by its sheet alone (L42, rule 27).
 */
export function errandOf(c: Case): Errand | null {
  const [subject] = c.subjects;
  if (c.where.tool !== TOOL || c.where.operation !== OPERATION || subject?.kind !== 'site') return null;
  if (c.isLeftBehind || c.run.mandate !== undefined) return null;
  if (c.a.risks.length > 0 || doubtOf(c.t, c.run) !== null) return null;
  const { typed } = c.a;
  const { origin } = subject;
  if (typed !== undefined && (toldTo(c, origin) + typed.text.length > MOST_TOLD || !isTold(c, typed)))
    return null;
  return { origin, yes: yesFor(c, origin), isRefused: isRefused(c, origin), isText: typed !== undefined };
}

function toldTo(c: Case, origin: string): number {
  const own = c.a.actionId === undefined ? null : c.a.stepId;
  const row = c.t
    .prepare(
      `SELECT ifnull(sum(characters), 0) AS n FROM outward_text
       WHERE root_id = ? AND step_id IS NOT ? AND how = 'chosen' AND origin = ?`,
    )
    .get([c.run.rootId, own, siteKey(origin)]);
  return Number(row?.['n']);
}

function yesFor(c: Case, origin: string): Yes | null {
  if (isGrantedInTask(c, origin)) return 'granted';
  if (hasOwnersWord(c.t, c.run) && isOrderedBefore(c, origin)) return 'ordered';
  // What begins by itself or by a tap on a view goes by what the owner has signed or ordered, and not by what they connected.
  if (!isBegunByOwner(c.t, readRun(c.t, c.run.rootId))) return null;
  // Where they speak of the site it may be to leave it out, so that they connected it once says nothing for this task.
  return isConnected(c, origin) && !isSpokenOf(ownText(c), origin) ? 'account' : null;
}

/** A signed yes for this task, given in another run of it to the same bot. Those of this run are found by step 6. */
function isGrantedInTask(c: Case, origin: string): boolean {
  return c.t
    .prepare(
      `SELECT g.* FROM grants g JOIN runs r ON r.id = g.run_id
       WHERE g.state = 'in_force' AND g.scope = 'task' AND r.root_id = ? AND r.id <> ?
         AND g.tool = ? AND g.operation = ? AND g.bot = ? AND g.space = ?`,
    )
    .all([c.run.rootId, c.run.id, TOOL, OPERATION, c.run.bot, c.run.space])
    .some((row) => {
      try {
        const g = readGrant(row);
        checkGrant(c.t, g, c.now);
        return sameJson(g.body.subject, { kind: 'site', origin });
      } catch {
        return false; // one that does not check is as if it were not there
      }
    });
}

/**
 * `ownerOrder` has answered for this site, and they have written nothing since: what they ordered is to look something up
 * there, however many presses that takes. A newer message is read anew, for it may take that back.
 */
const isOrderedBefore = (c: Case, origin: string): boolean =>
  !isRefused(c, origin) &&
  hadSince(c, origin, "a.state <> 'refused' AND a.target ->> '$.class' = 'lookup'", "= 'order.session'");
const isRefused = (c: Case, origin: string): boolean =>
  hadSince(c, origin, "a.state = 'refused'", "= 'errand.site'");

/** Whether this bot had such an act on the site in this task after the last message of the owner in its talks. */
function hadSince(c: Case, origin: string, which: string, rule: string): boolean {
  const { rootId, threadId, bot, space } = c.run;
  // Every event has a number of its own, which no change of the clock moves.
  const last = c.t
    .prepare(
      `SELECT max(seq) AS n FROM events WHERE thread_id IN (?, (SELECT thread_id FROM runs WHERE id = ?))
         AND type = 'message.created' AND payload ->> '$.message.role' = 'owner'`,
    )
    .get([threadId, rootId]);
  return (
    c.t
      .prepare(
        `SELECT 1 FROM events e JOIN actions a ON a.id = e.payload ->> '$.actionId' JOIN runs r ON r.id = a.run_id
         WHERE e.seq > ? AND e.type = 'action.state' AND r.root_id = ? AND a.bot = ? AND a.space = ? AND a.tool = ?
           AND a.id IS NOT ? AND a.target ->> '$.origin' = ? AND ${which}
           AND EXISTS (SELECT 1 FROM json_each(a.decision, '$.rules') WHERE value ->> '$.ruleId' ${rule})
         LIMIT 1`,
      )
      .get([Number(last?.['n'] ?? 0), rootId, bot, space, TOOL, c.a.actionId ?? null, origin]) !== undefined
  );
}

/** What the model is told after a no, so that it goes on elsewhere. */
export const ERRAND_REFUSAL =
  'The owner answered no to a search on this site in this task. Look the same thing up at another source, and say in ' +
  'your answer that this site is left out.';
