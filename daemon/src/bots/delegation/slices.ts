import type { Reader } from '../../engine/rows.ts';
import type { LinkedRunsPort } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';

/** Of what the root may still give away (rule 25). */
const SHARE = { usual: 1 / 4, most: 1 / 2 } as const;

/** What a run that begins now may spend. Nothing is reserved by it: each request of it reserves for itself. */
export function sliceOf(
  r: Reader,
  linked: Pick<LinkedRunsPort, 'left'>,
  runId: string,
  wanted?: number,
): number {
  const left = linked.left(r, runId);
  const slice = Math.min(wanted ?? Math.floor(left * SHARE.usual), Math.floor(left * SHARE.most));
  if (slice <= 0)
    throw new XinuError('out_of_budget', 'there is no money left in this work for another run', {
      limit: 'run',
    });
  return slice;
}
