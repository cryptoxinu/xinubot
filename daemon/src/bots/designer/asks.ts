import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { askedIn } from './fields.ts';
import { MOST_ASKS, filledIn, interviewOf } from './interview.ts';

const refuse = (why: string, reason: string): never => {
  throw new XinuError('policy_blocked', why, { reason });
};
const DRAFT = 'show the draft, and let the owner correct it';

/**
 * Refuses the seventh question on the way to a new bot, whichever day and run it is asked in, and before that each one
 * whose answer is known. It begins anew with the next bot.
 */
export function requireFewAsks(r: Reader, o: { threadId: string; runId: string; prompt: string }): void {
  const interview = interviewOf(r, o);
  if (interview === null) return;
  if (interview.asked >= MOST_ASKS)
    refuse(
      `you have asked ${MOST_ASKS} questions for this bot, and that is the most. Fill what is open with your best guess, ${DRAFT}`,
      'enough_asked',
    );
  // A later run may ask about something else in between. One that has loaded the way to make a bot asks for the bot.
  if (!interview.isLoaded) return;
  const { open } = filledIn(r, o, interview);
  if (open.length === 0)
    refuse(
      `nothing is open for this bot: the owner has said it, or it is taken as the skill says. Ask nothing, ${DRAFT}`,
      'nothing_open',
    );
  const asked = askedIn(o.prompt);
  if (asked.length > 0 && !asked.some((f) => open.includes(f)))
    refuse(
      `that is known already (${asked.join(', ')}). Open is only: ${open.join(', ')}. Ask for that, or ${DRAFT}`,
      'known_already',
    );
}
