import type { ToolContext, ToolWait } from '../types.ts';

/** For a run that began by itself: the next one of its kind asks again, and must not find this one still waiting. */
const UNATTENDED_MS = 24 * 60 * 60_000;
const NO_END = Number.MAX_SAFE_INTEGER;

type Asking = Pick<ToolContext, 'clock' | 'attended'>;
/**
 * Until when a run waits for its owner, whatever it needs of them: an answer, a sign-in, a look at a list or a draft. What
 * the owner has asked for waits until they answer, write something else or stop it: no time takes a step from them, however
 * long they were away.
 */
export const untilAnswer = ({ clock, attended }: Asking): number =>
  attended ? NO_END : clock.now() + UNATTENDED_MS;
/** The wait of a run for the answer to its question. */
export const forAnswer = (ctx: Asking, card: string): ToolWait & { needs: 'question' } => ({
  needs: 'question',
  card,
  expiresAt: untilAnswer(ctx),
});
