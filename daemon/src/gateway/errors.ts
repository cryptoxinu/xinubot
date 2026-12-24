import type { ErrorBody, ErrorCode } from '@xinu/proto';
import { XinuError } from '../errors.ts';

/** Any code that is not here is 409: the request was understood and the present state refuses it. */
const STATUS: Partial<Record<ErrorCode, number>> = {
  invalid_argument: 400,
  unauthenticated: 401,
  bad_signature: 401,
  device_revoked: 403,
  policy_blocked: 403,
  needs_approval: 403,
  approval_expired: 403,
  approval_mismatch: 403,
  not_found: 404,
  provider_capacity: 429,
  tool_failed: 502,
  unsupported: 501,
  timeout: 504,
  vault_unavailable: 503,
  needs_device: 403,
  disk_low: 507,
};

export interface HttpError {
  status: number;
  body: ErrorBody;
}

/** An error as a client sees it. One we did not write is 500 with a request id and nothing of its text. */
export function httpError(e: unknown, requestId: string): HttpError {
  if (!(e instanceof XinuError)) {
    const body: ErrorBody = {
      ...{ code: 'tool_failed', message: 'something went wrong', retryable: false },
      details: { requestId },
    };
    return { status: 500, body };
  }
  const tooLarge = e.code === 'invalid_argument' && e.details?.['maxBytes'] !== undefined;
  const tooMany = e.details?.['perSecond'] !== undefined;
  const { code, message, retryable, details } = e;
  return {
    status: tooLarge ? 413 : tooMany ? 429 : (STATUS[code] ?? 409),
    body: { code, message, retryable, ...(details === undefined ? {} : { details }) },
  };
}

/** What an app needs to choose its sentence. Each is a word of ours or an id, and no text from outside has their form. */
const SAID = ['reason', 'accountId', 'part', 'space', 'kept'] as const;
const WORD = /^(?:[a-z][a-z0-9_]{0,63}|acc_[0-9A-HJKMNP-TV-Z]{26})$/;

/** For the handler of a transient route: the code, and no word that could name a value (SEC-171). */
export function bare(e: unknown): XinuError {
  if (!(e instanceof XinuError)) return new XinuError('tool_failed', 'the request failed');
  const said = SAID.flatMap((k) => {
    const v = e.details?.[k];
    return typeof v === 'string' && WORD.test(v) ? [[k, v] as const] : [];
  });
  return new XinuError(
    e.code,
    'the request failed',
    ...(said.length === 0 ? [] : [Object.fromEntries(said)]),
  );
}
