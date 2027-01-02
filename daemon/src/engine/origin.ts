import type { Tx } from '../store/index.ts';

/** Where a run comes from (R-491). `job_fired`: a job of the owner's that a mail, a message or a call of somebody fired. */
export type RunOrigin = 'owner' | 'job_fired' | 'other';

/** What makes a run begin. Whoever starts one names it; a start that names none is nobody's. */
export type RunCause =
  /** A message, a tap or a spoken sentence of the owner, on a paired device or the command line. */
  | 'owner_message'
  /** A job, a reminder or a routine of the owner's that a time fired. */
  | 'schedule'
  /** A job of the owner's fired by a thing of their own: a file, a calendar, a tile, a page that is watched. */
  | 'owner_event'
  /** A step of a system that the owner switched on (L41). */
  | 'system_step'
  /** The bot's own work that the owner switched on (L91). */
  | 'proactive'
  /** A job of the owner's fired by a mail, a message or a call of another person. */
  | 'others_event'
  /** A mail, a message or a call of another person that begins a run by itself. */
  | 'inbound'
  | 'guest';

const ORIGINS: Readonly<Record<RunCause, RunOrigin>> = {
  ...{ owner_message: 'owner', schedule: 'owner', owner_event: 'owner', system_step: 'owner' },
  ...{ proactive: 'owner', others_event: 'job_fired', inbound: 'other', guest: 'other' },
};

/** A run below another one comes from where that one does, whatever it names. */
export function originOf(cause: RunCause | undefined, parent?: { origin: RunOrigin }): RunOrigin {
  if (parent !== undefined) return parent.origin;
  return cause !== undefined && Object.hasOwn(ORIGINS, cause) ? ORIGINS[cause] : 'other';
}

/**
 * The one writer of `runs.origin`, in the transaction that makes the run. What stands above it is read from its own row:
 * its parent, or the run whose order it takes up again. One whose row is gone vouches for nothing. How far that one had read
 * by now is kept with it, as it goes on reading.
 */
export function writeOrigin(t: Pick<Tx, 'prepare'>, runId: string, cause?: RunCause): void {
  const row = t
    .prepare(
      `SELECT a.origin, a.input_seq, coalesce(r.parent_id, nullif(r.root_id, r.id)) AS above FROM runs r
       LEFT JOIN runs a ON a.id = coalesce(r.parent_id, nullif(r.root_id, r.id)) WHERE r.id = ?`,
    )
    .get([runId]);
  const isBelow = row === undefined || row['above'] !== null;
  const above = { origin: (row?.['origin'] ?? 'other') as RunOrigin };
  t.prepare('UPDATE runs SET origin = ?, is_origin_said = 1, above_read_to = ? WHERE id = ?').run([
    ...[originOf(cause, isBelow ? above : undefined), row?.['input_seq'] ?? null, runId],
  ]);
}

/** Who fires a trigger of a job: a time, a thing of the owner's own, or somebody else. */
export type FiredBy = 'time' | 'owner' | 'others';
const TIMES: ReadonlySet<string> = new Set(['cron', 'once']);
/** Their events are the word of somebody outside, whatever the kind says of itself. */
const FROM_OUTSIDE: ReadonlySet<string> = new Set(['call', 'mail', 'message', 'webhook']);

/** `said`: what the kind says of itself. One that says nothing, or something else, is fired by others. */
export function firedBy(kind: string, said?: string): FiredBy {
  if (TIMES.has(kind)) return 'time';
  return !FROM_OUTSIDE.has(kind) && (said === 'time' || said === 'owner') ? said : 'others';
}
/** Of a job that any of these may have fired. */
export function causeOfJob(by: readonly FiredBy[]): RunCause {
  if (by.length === 0 || by.includes('others')) return 'others_event';
  return by.includes('owner') ? 'owner_event' : 'schedule';
}
