import type { ErrorCode } from '@xinu/proto';
import type { PictureRefusal } from './types.ts';

export interface HttpFailure {
  /** Null for an error inside a stream that had begun with 200. */
  status: number | null;
  headers: Headers | null;
  body: string;
}
/** What became of a request that had left and has no whole answer: its connection broke, or nothing came in time. */
export type Lost = 'broke' | 'silent';
export interface Failure {
  code: ErrorCode;
  /** Whose breaker opens: that of the vendor's address, that of the profile, or none. */
  cools: 'vendor' | 'profile' | null;
  /** The time the provider named, in ms since the epoch. */
  until?: number;
  /** No connection to it came about, which can be over in a moment. */
  unreached?: true;
  /** The request had left, and the whole answer never came. */
  lost?: Lost;
  /** The provider does not know the model. */
  modelMissing?: true;
  /** There is nothing at the address that was asked. */
  nothingThere?: true;
  /** The model is on a socket that others could answer at. */
  misplaced?: true;
  /** It will not make this picture. */
  refusal?: PictureRefusal;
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

/** The last moment that a date can name. */
const LAST_MS = 8.64e15;
/** Whole ms of seconds like `59.2500001`, rounded up before they are added to a date, which would lose the rest. */
function msOf(seconds: string): number {
  const [whole = '', part = ''] = seconds.split('.');
  return (
    Number(whole) * 1000 + Number(part.slice(0, 3).padEnd(3, '0')) + (/[1-9]/.test(part.slice(3)) ? 1 : 0)
  );
}
/** A time in a text; one without seconds is that of the full minute. */
function dateIn(text: string): number {
  const d = /(\d{4}-\d\d-\d\d)(?: at |T| )(\d\d:\d\d)(?::(\d\d(?:\.\d+)?))?\s?(?:UTC|Z)/.exec(text);
  return d === null ? NaN : Date.parse(`${d[1]}T${d[2]}:00Z`) + msOf(d[3] ?? '0');
}

/** When the provider will answer again: its header, the delay in its body, or the date in its sentence. */
export function statedTime(f: HttpFailure, now: number): number | undefined {
  const known = (at: number): number | undefined => (at <= LAST_MS ? Math.max(now, at) : undefined);
  const header = f.headers?.get('retry-after')?.trim();
  if (header !== undefined && header !== '') {
    if (/^\d+(\.\d+)?$/.test(header)) return known(now + msOf(header));
    const at = dateIn(header) || Date.parse(header);
    if (Number.isFinite(at)) return known(at);
  }
  const delay = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(f.body)?.[1];
  if (delay !== undefined) return known(now + msOf(delay));
  const at = dateIn(f.body);
  return at > now ? at : undefined;
}

/** Codes from the vendors' public references. Any other word in that place could be a piece of the request. */
const KNOWN_CODES = new Set([
  ...[
    'invalid_request_error',
    'authentication_error',
    'billing_error',
    'permission_error',
    'not_found_error',
  ],
  ...['request_too_large', 'rate_limit_error', 'timeout_error', 'api_error', 'overloaded_error'],
  ...[
    'enforced_spend_limit_reached',
    'insufficient_quota',
    'credit_balance_exhausted',
    'rate_limit_exceeded',
  ],
  ...['organization_spend_limit_exceeded', 'project_spend_limit_exceeded', 'api_key_spend_limit_exceeded'],
  ...['organization_usage_limit_exceeded', 'project_usage_limit_exceeded', 'api_key_usage_limit_exceeded'],
  ...['billing_hard_limit_reached', 'invalid_api_key', 'model_not_found', 'context_length_exceeded'],
  ...['server_error', 'unsupported_parameter', 'unsupported_value', 'invalid_value', 'unknown_parameter'],
  ...['missing_required_parameter', 'invalid_type', 'invalid_json_schema'],
  ...['INVALID_ARGUMENT', 'FAILED_PRECONDITION', 'PERMISSION_DENIED', 'UNAUTHENTICATED', 'NOT_FOUND'],
  ...['RESOURCE_EXHAUSTED', 'INTERNAL', 'UNAVAILABLE', 'DEADLINE_EXCEEDED', 'CANCELLED'],
]);
/** The provider's own short code, when it is a known one. */
export const knownCode = (body: string): string | null =>
  [...body.matchAll(/"(?:error_code|code|type|status)"\s*:\s*"([a-zA-Z][\w.-]{2,50})"/g)]
    .map((m) => m[1] ?? '')
    .find((c) => KNOWN_CODES.has(c)) ?? null;
const tag = (body: string): string => {
  const code = knownCode(body);
  return code === null ? '' : `, ${code}`;
};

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
