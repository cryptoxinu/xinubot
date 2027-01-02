/** How a turn of Google's program failed, in the terms that a plan's runtime reads. */
import type { Json } from '@xinu/proto';
import type { Failure } from '../codex-plan/errors.ts';

export type { Failure };

/**
 * The program gives one sentence, with the status of Google's answer in it: `… Error 401, Message: …, Status:
 * UNAUTHENTICATED, Details: []` (seen with 1.6.4). Nothing else of the sentence is used.
 */
export function failureOf(said: Json): Failure {
  const status = typeof said === 'string' ? Number(/\bError (\d{3})\b/.exec(said)?.[1] ?? NaN) : NaN;
  if (Number.isNaN(status)) return { status: null, isLimit: false };
  switch (status) {
    case 401:
      return { status, error: 'authentication_failed', isLimit: false };
    case 403:
      // A denied model or operation is not evidence that the account was signed out.
      return { status: null, error: 'invalid_request', isLimit: false };
    case 402:
    case 429:
      return { status: 429, error: 'rate_limit', isLimit: true };
    case 404:
      return { status, error: 'model_not_found', isLimit: false };
    case 400:
      return { status, error: 'invalid_request', isLimit: false };
    default:
      return status >= 500 ? { status, error: 'overloaded', isLimit: false } : { status, isLimit: false };
  }
}
