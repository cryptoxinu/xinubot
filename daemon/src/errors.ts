import type { ErrorCode, JsonObject, Labels } from '@xinu/proto';

/** Codes after which the same request can succeed without a change. */
const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  ...(['timeout', 'provider_capacity', 'disk_low', 'host_busy', 'vault_unavailable'] as const),
]);

/** An error with one of the stable codes. Use Unlogged for private words and Quoted for outside text. */
export class XinuError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly details: JsonObject | undefined;

  constructor(code: ErrorCode, message: string, details?: JsonObject) {
    super(message);
    this.name = 'XinuError';
    this.code = code;
    this.retryable = RETRYABLE.has(code);
    this.details = details;
  }
}

/**
 * An error in words of ours that name somebody, or something of the owner's, as they are called: a person, a mailbox with
 * its address. Whoever asked is told them, and the log has the code alone.
 */
export class Unlogged extends XinuError {
  constructor(code: ErrorCode, message: string, details?: JsonObject) {
    super(code, message, details);
    this.name = 'Unlogged';
  }
}

/**
 * An error whose words name what stands in a file or came from outside, such as the names of the sheets that there are. It
 * reaches a model as text of that origin and never a log. `labels`: of what is quoted, where that is known.
 */
export class Quoted extends Unlogged {
  readonly labels: Labels | undefined;
  constructor(e: Pick<XinuError, 'code' | 'message' | 'details'>, labels?: Labels) {
    super(e.code, e.message, e.details);
    this.name = 'Quoted';
    this.labels = labels;
  }
}

/** The same error with more that is known of it. One that quotes or names somebody still does. */
export function withMore(e: XinuError, more: JsonObject): XinuError {
  const next = [e.code, e.message, { ...e.details, ...more }] as const;
  if (e instanceof Quoted) return new Quoted(new XinuError(...next), e.labels);
  return e instanceof Unlogged ? new Unlogged(...next) : new XinuError(...next);
}

/** For what moves things at home: a request that was held up on its way is refused, and not done minutes later (R-537). */
export function mustBeInTime(until: number | undefined, now: number): void {
  if (until !== undefined && now > until) throw new XinuError('house_too_late', 'it came too late');
}

/** What may be logged about any thrown value: its code or kind, and a message only when it is public. */
export function errorFields(e: unknown): { error: string; message?: string } {
  if (e instanceof Unlogged) return { error: e.code };
  if (e instanceof XinuError) return { error: e.code, message: e.message };
  if (!(e instanceof Error)) return { error: 'unknown' };
  const code = (e as { code?: unknown }).code;
  return { error: typeof code === 'string' ? code : e.name };
}

/** Gives a failure of the disk a code of ours; any other error goes on as it is. */
export function diskError(e: unknown): unknown {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') return new XinuError('disk_low', 'the disk is full');
  if (code === 'EIO') return new XinuError('tool_failed', 'the disk could not be read or written');
  return e;
}
