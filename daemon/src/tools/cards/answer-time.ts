import { LONGEST_MS } from '../../engine/freeze.ts';
import type { ToolContext, ToolWait } from '../types.ts';

const NO_END = Number.MAX_SAFE_INTEGER;
/**
 * The wait of a run for the answer to its question. What the owner has asked for waits until they answer, write something
 * else or stop it: no time takes a question from them, however long they were away. Of work that began by itself the next one
 * asks anew and takes this one back (`scheduler/beside.ts`), so it waits only as long as an act does.
 */
export const forAnswer = (
  ctx: Pick<ToolContext, 'clock' | 'attended'>,
): ToolWait & { needs: 'question' } => ({
  needs: 'question',
  expiresAt: ctx.attended ? NO_END : ctx.clock.now() + LONGEST_MS,
});
