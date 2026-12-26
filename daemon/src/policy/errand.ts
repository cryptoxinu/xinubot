import type { JsonObject, Subject } from '@xinu/proto';
import { type Word, wordInBlocks } from '../browser/said-of-sites.ts';
import { readRun } from '../engine/rows.ts';
import type { Case } from './case.ts';
import { sameJson } from './case.ts';
import { withAddress } from './errand-names.ts';
import { checkGrant, readGrant } from './grants.ts';
import { isConnected, siteKey } from './named-sites.ts';
import { doubtOf, isBegunByOwner } from './steps.ts';
import { isTold, ownTexts } from './told.ts';

/** The one tool that looks something up on a site by pressing and typing. */
const TOOL = 'browser';
const OPERATION = 'act';
/** Of told texts, to one site in one task. What is more is judged like any other text. */
const MOST_TOLD = 512;

/** Who gave the yes for looking things up on a site in this task (R-540). */
export type Yes = 'named' | 'account' | 'granted';
export interface Errand {
  origin: string;
  /** Null: nobody has said yes for this site yet. */
  yes: Yes | null;
  /** The owner has said no to the question in this task. */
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
  // What begins by itself or by a tap on a view goes by what the owner has signed, and by no word in a talk.
  if (!isBegunByOwner(c.t, readRun(c.t, c.run.rootId))) return null;
  const said = lastWord(c, origin);
  if (said !== null) return said === 'names' ? 'named' : null;
  return isConnected(c, origin) ? 'account' : null;
}

/** The owner's last word on this site in the talk of this task, by its address or by its name. */
function lastWord(c: Case, origin: string): Word | null {
  for (const blocks of ownTexts(c)) {
    const word = wordInBlocks(blocks, origin, withAddress);
    if (word !== null) return word;
  }
  return null;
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

function isRefused(c: Case, origin: string): boolean {
  return (
    c.t
      .prepare(
        `SELECT 1 FROM actions a JOIN runs r ON r.id = a.run_id
         WHERE r.root_id = ? AND a.state = 'refused' AND a.tool = ? AND a.id IS NOT ?
           AND json_extract(a.target, '$.origin') = ?
           AND EXISTS (SELECT 1 FROM json_each(a.decision, '$.rules') WHERE json_extract(value, '$.ruleId') = 'errand.site')
         LIMIT 1`,
      )
      .get([c.run.rootId, TOOL, c.a.actionId ?? null, origin]) !== undefined
  );
}

/** What the model is told after a no, so that it goes on elsewhere. */
export const ERRAND_REFUSAL =
  'The owner answered no to a search on this site in this task. Look the same thing up at another source, and say in ' +
  'your answer that this site is left out.';
