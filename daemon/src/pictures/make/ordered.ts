import type { Labels } from '@xinu/proto';
import { inQuestion } from '../../engine/in-question.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { isBegunByOwner } from '../../policy/steps.ts';

/** Whether the run goes back to the owner: to a message of theirs, or to a job that is theirs. */
const isOfOwner = (r: Reader, root: Run): boolean =>
  isBegunByOwner(r, root) || (root.automation !== undefined && root.origin === 'owner');

/**
 * Whether this picture needs no question: the run is the owner's, no device in question had a word in it, and all that it
 * has read is theirs too. Then it costs what was asked for, as a thought of a bot does. What a talk has read can hold an
 * order of somebody else, so there the policy says whether the owner's own words ask for it (R-708).
 */
export function isWanted(r: Reader, runId: string, labels: Labels): boolean {
  const run = readRun(r, runId);
  return isOfOwner(r, readRun(r, run.rootId)) && !inQuestion(r, run.id) && !labels.untrusted;
}
