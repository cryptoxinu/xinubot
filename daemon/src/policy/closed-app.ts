import { isLockOn } from '../unlock/settings.ts';
import type { Case } from './case.ts';
import { freeRule } from './free-list.ts';

/**
 * R-704: words that came while the owner's app was closed could be anybody's who holds their device. Such work reads, answers
 * and keeps notes as any other, and asks before each act with weight, whatever a mode, full access or a permission allows. It
 * is a reason to ask and never a block.
 */
export const WHILE_CLOSED = 'while_closed';

/** In SQL: the ids of the owner's words behind the run `?`: its own, those of its work, and those of whatever handed it on. */
const BEHIND = `WITH RECURSIVE up (id) AS (VALUES (?) UNION SELECT x.value FROM up JOIN runs r ON r.id = up.id,
    json_each(json_array(r.root_id, r.parent_id)) x WHERE x.value IS NOT NULL)
  SELECT id FROM messages WHERE run_id IN (SELECT id FROM up) AND role = 'owner'`;
const CLOSED_WORDS = `${BEHIND} AND proof NOT GLOB 'session:*' AND proof NOT GLOB 'held:*'`;
export const hasClosedRequest = (r: Pick<Case['t'], 'prepare'>, runId: string): boolean =>
  isLockOn(r) && r.prepare(`${BEHIND} AND proof GLOB 'closed:*' LIMIT 1`).get([runId]) !== undefined;

/** Those that make up a request: nobody has answered them, or the owner has said that they were theirs. */
export const ASKED_WORDS = `${BEHIND} AND (proof GLOB 'closed:*' OR proof GLOB 'held:*:*')`;

export const isWhileClosed = ({ t, run }: Pick<Case, 't' | 'run'>): boolean =>
  isLockOn(t) && t.prepare(`${CLOSED_WORDS} LIMIT 1`).get([run.id]) !== undefined;

/** It reaches somebody or changes something outside, and is not one of the owner's own small things (R-155). */
export const hasWeight = (c: Case): boolean => c.external && c.a.effect !== 'read' && freeRule(c) === null;
