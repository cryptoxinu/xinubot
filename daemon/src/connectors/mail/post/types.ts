import type { Credentials } from '../../../connections/types.ts';
import { EffectNotApplied } from '../../../engine/types.ts';
import type { Letter } from '../letter.ts';

/** One mail to be handed to the service of its account. */
export interface Submission {
  letter: Letter;
  /** The thread that it answers, as the provider names it. */
  threadId?: string;
  /**
   * Asked right before the first byte of the mail leaves, however long the way to there took. It throws while the owner has
   * sending switched off, and then nothing of the mail goes.
   */
  mayGo: () => void;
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
  /** Whether the service takes a mail of so many bytes (`bytesOut`). Without it nobody knows of a limit. */
  takes?(bytes: number): boolean;
  post(c: Credentials, s: Submission, signal: AbortSignal): Promise<Taken>;
}
/** What is done before anything leaves. Whatever fails there is proof that nothing has. */
export async function beforeIt<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof EffectNotApplied) throw e;
    throw Object.assign(new EffectNotApplied('the mail could not be made ready'), { cause: e });
  }
}
