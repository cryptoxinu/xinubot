import type { ErrorCode } from '@xinu/proto';

export interface HttpFailure {
  /** Null for an error inside a stream that had begun with 200. */
  status: number | null;
  headers: Headers | null;
  body: string;
}
export interface Failure {
  code: ErrorCode;
  /** Whose breaker opens: that of the vendor's address, that of the profile, or none. */
  cools: 'vendor' | 'profile' | null;
  /** The time the provider named, in ms since the epoch. */
  until?: number;
  /** The provider does not know the model. */
  modelMissing?: true;
  /** There is nothing at the address that was asked. */
  nothingThere?: true;
  /** Our words, with the status and the provider's short code. Never its message, which can quote the request. */
  detail: string;
}

/** Codes that mean an empty account or a spending limit, whatever pause is named beside them. */
const SPENT =
  /insufficient_quota|credit_balance_exhausted|(organization|project|api_key)_(spend|usage)_limit_exceeded|spend_limit_reached|billing_hard_limit|billing_error/i;
/** A pause shorter than this brings no money back. */
const SPENT_MS = 15 * 60_000;
const QUOTA =
  /credit_balance|credit balance|usage_limit_exceeded|usage limits|billing details|insufficient[ _](funds|balance|credits?)|exceeded your current quota|out of credits/i;
const PER_DAY = /per ?day/i;
const TOO_LONG =
  /context_length|context window|context_too_long|prompt is too long|too many tokens|maximum context|input is too long|input token count[^"]*exceeds|request_too_large/i;
const MODEL_MISSING =
  /model_not_found|"model: |unknown model|no such model|model[^"]{0,80}(not found|does not exist|is not supported)/i;
const UPSTREAM = /no workers|upstream|overloaded|over capacity|unavailable/i;
const BUSY = /rate_limit|too many requests|resource_exhausted|quota/i;
/** Google refuses a wrong key as a bad request. */
const BAD_KEY = /API_KEY_INVALID|API key not valid|invalid_api_key/i;
const SIGN_IN = /authentication_error|invalid_api_key|permission_error|unauthenticated/i;

/** In ms, of a text like `:59.25`; a time without seconds is that of the full minute. */
const secondsOf = (text: string | undefined): number => Number(text?.slice(1) ?? 0) * 1000;

/** When the provider will answer again: its header, the delay in its body, or the date in its sentence. */
export function statedTime(f: HttpFailure, now: number): number | undefined {
  const header = f.headers?.get('retry-after')?.trim();
  if (header !== undefined && header !== '') {
    const at = /^\d+(\.\d+)?$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
    if (Number.isFinite(at)) return Math.max(now, Math.ceil(at));
  }
  const delay = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(f.body)?.[1];
  if (delay !== undefined) return Math.ceil(now + Number(delay) * 1000);
  const date = /(\d{4}-\d\d-\d\d)(?: at |T| )(\d\d:\d\d)(:\d\d(?:\.\d+)?)?\s?(?:UTC|Z)/.exec(f.body);
  const at = date === null ? NaN : Math.ceil(secondsOf(date[3]) + Date.parse(`${date[1]}T${date[2]}:00Z`));
  return at > now ? at : undefined;
}

/** The provider's own short code, when it is one. */
function tag(body: string): string {
  const found = [...body.matchAll(/"(?:error_code|code|type|status)"\s*:\s*"([a-zA-Z][\w.-]{2,50})"/g)]
    .map((m) => m[1])
    .filter((t) => t !== 'error');
  return found[0] === undefined ? '' : `, ${found[0]}`;
}

export function classify(f: HttpFailure, now: number): Failure {
  const { status, body } = f;
  const detail = `${status === null ? 'the stream reported an error' : `status ${status}`}${tag(body)}`;
  const stated = statedTime(f, now);
  const until = stated === undefined ? {} : { until: stated };
  const inStream = status === null;
  // A limit by the minute can use the same words as an empty account; the wait tells them apart.
  const shortWait = stated !== undefined && stated - now <= 3_600_000 && !PER_DAY.test(body);
  if (SPENT.test(body)) {
    const long = stated !== undefined && stated - now >= SPENT_MS;
    return { code: 'provider_quota', cools: 'profile', ...(long ? until : {}), detail };
  }
  if (status === 402 || (QUOTA.test(body) && !(status === 429 && shortWait)))
    return { code: 'provider_quota', cools: 'profile', ...until, detail };
  if (
    [401, 403].includes(status ?? 0) ||
    (status === 400 && BAD_KEY.test(body)) ||
    (inStream && SIGN_IN.test(body))
  )
    return { code: 'provider_auth', cools: null, detail };
  if ((status === 400 || status === 413 || inStream) && TOO_LONG.test(body))
    return { code: 'context_too_long', cools: null, detail };
  if (status === 413) return { code: 'context_too_long', cools: null, detail };
  if ((status === 404 || status === 400) && MODEL_MISSING.test(body))
    return { code: 'provider_error', cools: null, modelMissing: true, detail };
  if (status === 404) return { code: 'provider_error', cools: null, nothingThere: true, detail };
  if (status === 503 || status === 529 || ((status === 429 || inStream) && UPSTREAM.test(body)))
    return { code: 'provider_capacity', cools: 'vendor', ...until, detail };
  if (status === 429 || (inStream && BUSY.test(body)))
    return { code: 'provider_capacity', cools: 'profile', ...until, detail };
  if (status !== null && status >= 400 && status < 500 && status !== 408)
    return { code: 'invalid_argument', cools: null, detail };
  return { code: 'provider_error', cools: null, detail };
}

/** After these the next model may be tried; the others are the fault of the request or of its limits. */
export const movesOn = (code: ErrorCode): boolean =>
  ['provider_capacity', 'provider_quota', 'provider_auth', 'provider_error', 'timeout'].includes(code);
export const retryable = (code: ErrorCode): boolean =>
  ['provider_capacity', 'provider_error', 'timeout'].includes(code);
