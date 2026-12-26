import type { Credentials } from '../../../connections/types.ts';
import type { Letter } from '../letter.ts';

/** One mail to be handed to the service of its account. */
export interface Submission {
  letter: Letter;
  /** The thread that it answers, as the provider names it. */
  threadId?: string;
}
/** What the service said when it took the mail. Not each of them names it. */
export interface Taken {
  messageId?: string;
  threadId?: string;
}
/**
 * Hands a mail over, once. Nothing below it tries again. It throws `EffectNotApplied` only when the service has clearly
 * refused it or nothing of it can have gone out; any other error means that nobody knows (rules 27, 29 and 30).
 */
export interface Poster {
  post(c: Credentials, s: Submission, signal: AbortSignal): Promise<Taken>;
}
