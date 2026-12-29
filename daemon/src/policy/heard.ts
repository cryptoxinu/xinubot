import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { Case } from './case.ts';
import { freeRule } from './free-list.ts';

/**
 * R-679: words that a microphone of the room took in a live talk, or that followed the name of a bot, could be anybody's
 * who was there, or those of a television. Such work does all that it is asked for, and an act with weight comes to the
 * owner once, on its sheet. It is a reason to ask and never a block. Words by the button, or by a microphone that the owner
 * wears, are theirs.
 */
export const HEARD_OPEN = 'heard_open';

/** The owner's messages behind the run `?`: its own, those of its work, and those of whatever handed it on. */
const HEARD = `WITH RECURSIVE up (id) AS (VALUES (?) UNION SELECT x.value FROM up JOIN runs r ON r.id = up.id,
    json_each(json_array(r.root_id, r.parent_id)) x WHERE x.value IS NOT NULL)
  SELECT 1 AS n FROM messages m, json_each(m.blocks) b
  WHERE m.run_id IN (SELECT id FROM up) AND m.role = 'owner' AND json_extract(b.value, '$.heard') IN ('open', 'name') LIMIT 1`;

export const isHeardOpenly = (r: Reader, run: Pick<Run, 'id'>): boolean =>
  r.prepare(HEARD).get([run.id]) !== undefined;

/** It reaches somebody or changes something outside, and is not one of the owner's own small things (R-155). */
export const hasWeight = (c: Case): boolean => c.external && c.a.effect !== 'read' && freeRule(c) === null;
