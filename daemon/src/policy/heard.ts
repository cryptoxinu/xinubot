import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { BEHIND } from './closed-app.ts';

/**
 * R-679: words that a microphone of the room took in a live talk, or that followed the name of a bot, could be anybody's
 * who was there, or those of a television. Such work does all that it is asked for, and an act with weight comes to the
 * owner once, on its sheet. It is a reason to ask and never a block. Words by the button, or by a microphone that the owner
 * wears, are theirs.
 */
export const HEARD_OPEN = 'heard_open';

const HEARD = `${BEHIND} AND EXISTS (
  SELECT 1 FROM json_each(messages.blocks) b WHERE json_extract(b.value, '$.heard') IN ('open', 'name')
) LIMIT 1`;

export const isHeardOpenly = (r: Reader, run: Pick<Run, 'id'>): boolean =>
  r.prepare(HEARD).get([run.id]) !== undefined;
