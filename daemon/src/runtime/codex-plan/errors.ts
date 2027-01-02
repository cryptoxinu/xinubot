/** How a turn of OpenAI's program failed, in the terms that a plan's runtime reads (`CodexErrorInfo`, rust-v0.180.0). */
import type { Json } from '@xinu/proto';
import type { SdkAssistantError } from '../claude-plan/transport.ts';
import { objectOf } from './rpc.ts';

export interface Failure {
  /** As the vendor's own address would have said it. Null: it said none. */
  status: number | null;
  error?: SdkAssistantError;
  /** The included use is gone, or a limit for paid use is reached. */
  isLimit: boolean;
}

const LIMITS = new Set([
  ...['usageLimitExceeded', 'sessionBudgetExceeded', 'apiKeySpendLimitExceeded', 'projectSpendLimitExceeded'],
  ...['organizationSpendLimitExceeded', 'gatewaySpendLimitExceeded'],
]);
const KNOWN: Record<string, Failure> = {
  rateLimitExceeded: { status: 429, error: 'rate_limit', isLimit: false },
  unauthorized: { status: 401, error: 'authentication_failed', isLimit: false },
  serverOverloaded: { status: 529, error: 'overloaded', isLimit: false },
  flexUnavailable: { status: 503, error: 'overloaded', isLimit: false },
  policyCapacityUnavailable: { status: 503, error: 'overloaded', isLimit: false },
  modelNotFound: { status: 404, error: 'model_not_found', isLimit: false },
  internalServerError: { status: 500, error: 'server_error', isLimit: false },
  badRequest: { status: 400, error: 'invalid_request', isLimit: false },
  contextWindowExceeded: { status: 400, error: 'invalid_request', isLimit: false },
};

/** `info`: a name, or an object whose one key is the name and which can hold the status of the answer. */
export function failureOf(info: Json): Failure {
  const o = objectOf(info);
  const name = typeof info === 'string' ? info : (Object.keys(o ?? {})[0] ?? 'other');
  if (LIMITS.has(name)) return { status: 429, error: 'rate_limit', isLimit: true };
  const known = KNOWN[name];
  if (known !== undefined) return known;
  const status = objectOf(o?.[name] ?? null)?.['httpStatusCode'];
  if (typeof status !== 'number') return { status: null, isLimit: false };
  if (status === 401 || status === 403) return { status, error: 'authentication_failed', isLimit: false };
  if (status === 429) return { status, error: 'rate_limit', isLimit: false };
  return { status, isLimit: false };
}
