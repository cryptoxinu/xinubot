import type { CallSheet } from '@xinu/proto';
import { inWriting } from '../numbers.ts';

/* All that code says on the line by itself. None of it is untrue, whoever listens. */

/**
 * Said at the start of every call, as its words are written down for the owner while it runs (R-697). It concerns the
 * other side, so it is no setting.
 */
export const NOTES_SAID = "I'm taking notes while we talk.";

export const HOLD = 'One moment, please.';
/** After nobody took over, and wherever nothing better may be said. */
export const PASSES = "I'll get back to you about that. Thank you, goodbye.";
export const NOT_THERE = "I couldn't get through just now. Can I take a message?";
export const URGENT_PASSES =
  "I'll pass this on right away. If anyone is in danger, please call 911 now. What should I pass on?";
export const NO_MORE_CALLS = "I'm sorry. You won't be called again. Goodbye.";
export const WRONG_NUMBER = "I'm sorry, I have the wrong number. Goodbye.";
export const NO_THANKS = 'No, thank you. Goodbye.';
export const NOT_HEARD = "Sorry, I didn't catch that. Could you say it again?";
export const STILL_THERE = 'Hello? Are you still there?';
/** The Mac of the bot stops in the middle of a call. */
export const HAS_TO_GO = 'Sorry, I have to go now. Goodbye.';
export const GOODBYE = 'Thank you, goodbye.';
/** In the place of words that were not true any more when it was their turn. */
export const LATER = "I'll get back to you about that.";
/** After something was written down. */
export const ANYTHING = 'Is there anything else?';
/** Said by code alone, so that the day and the time are those that were written down. */
export const setFor = (time: string): string => `All right, ${time}. That's set.`;
export const movedTo = (time: string): string => `All right, it's moved to ${time}.`;
/** Only where thinking takes long. */
export const FILLER = 'Let me see.';

const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);
const ended = (text: string): string => (/[.!?]$/u.test(text) ? text : `${text}.`);

/** The first sentence where the bot gave none. */
export function opensFor(about: CallSheet['about'], asks: string): string {
  const text = ended(asks.trim());
  if (about === 'opening_hours') return "I'd like to know when you're open.";
  if (about === 'question') return text.endsWith('?') ? text : `I have a question. ${text}`;
  return /^(?:an?|the|one|two|three|four|five|six) /iu.test(text)
    ? `I'd like ${lower(text)}`
    : `This is about ${lower(text)}`;
}

/**
 * The first sentences of a call, in the first person (R-547, point 5). Code speaks them as they stand on the sheet. `says`
 * is the wording that the owner has chosen: with `says_it` the first words say that the call is automated.
 */
export function openingFor(
  { name, number }: { name: string; number: string },
  opens: string,
  says: 'plain' | 'says_it' = 'plain',
): string {
  const first = says === 'says_it' ? `Hi, automated call for ${name}.` : 'Hi,';
  return `${first} ${ended(opens.trim())} The name is ${name}, my number is ${number.startsWith('+') ? inWriting(number) : number}. ${NOTES_SAID}`;
}
/** The same for a call that is answered (R-698). */
export const greetingFor = (name: string, says: 'plain' | 'says_it' = 'plain'): string =>
  says === 'says_it'
    ? `Hi, ${name}'s phone, this is automated. ${NOTES_SAID} How can I help?`
    : `Hi, ${name}'s phone, how can I help? ${NOTES_SAID}`;
