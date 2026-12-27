import type { Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Audience, audienceOfThreads, isSameAudience } from '../engine/automation-visibility.ts';
import { type Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Row, Tx } from '../store/index.ts';
import type { AutomationId, Priority, Provenance } from './automation.ts';

export type HoldCause =
  | 'owner'
  | 'budget'
  | 'restore'
  | 'unread'
  | 'failures'
  | 'mandate'
  | 'check_failed'
  | 'model'
  | 'device'
  | `account:${string}`
  // The reasons are an open list: whoever adds one gives its words.
  | (string & {});
/** The device of its private talk is no longer the owner's. No other device sees it, so all of it is told at once. */
export const DEVICE_REMOVED: HoldCause = 'device_removed';
export interface Hold {
  cause: HoldCause;
  since: number;
}
/** Why a version may run (rule 2). It is worked out once, when the version is installed. */
export type Authority =
  | { by: 'free' }
  | { by: 'full_access' }
  | { by: 'mandate'; mandateId: string; grantId: string }
  | { by: 'signed'; keyId?: string };
/** An address that a version reads, and who gave it to the thread that asked. */
export interface Given {
  url: string;
  from: string;
}

/** A row of `automations`. */
export interface Stored extends AutomationId {
  fileSha: string;
  version: number;
  approvedVersion: number | null;
  approvedDigest: string | null;
  enabled: boolean;
  priority: Priority;
  provenance: Provenance;
  unread: number;
  failures: number;
  budgetHits: number;
  holds: Hold[];
  nextDueAt: number | null;
  nextKey: string | null;
  zone: string | null;
  mandateId: string | null;
  authority: Authority | null;
  addresses: Given[];
  labels: Labels;
  threadId: string | null;
  originThread: string | null;
  space: string;
  perRunMicro: number;
  perDayMicro: number;
  results: number;
  toldDigest: string | null;
  offerAfter: number | null;
  /** Its bot switched it off, so its bot may switch it on again. Whatever else did waits for the owner. */
  offByBot: boolean;
  /** Of this row alone: one that is made anew under its name has another. */
  ownId: string;
  createdAt: number;
}

const COLUMNS = {
  ...{ fileSha: 'file_sha', version: 'version', approvedVersion: 'approved_version' },
  ...{ approvedDigest: 'approved_digest', enabled: 'enabled', priority: 'priority' },
  ...{ provenance: 'provenance', unread: 'unread_count', failures: 'failure_count' },
  ...{ budgetHits: 'budget_hits', holds: 'holds', nextDueAt: 'next_due_at', nextKey: 'next_key' },
  ...{ zone: 'zone', mandateId: 'mandate_id', authority: 'authority', addresses: 'addresses' },
  ...{ labels: 'labels', threadId: 'thread_id', originThread: 'origin_thread', space: 'space' },
  ...{ perRunMicro: 'per_run_micro', perDayMicro: 'per_day_micro', results: 'results' },
  ...{
    toldDigest: 'told_digest',
    offerAfter: 'offer_after',
    offByBot: 'off_by_bot',
    ownId: 'own_id',
    createdAt: 'created_at',
  },
} as const satisfies Record<Exclude<keyof Stored, keyof AutomationId>, string>;
type Field = keyof typeof COLUMNS;
const FLAGS: ReadonlySet<string> = new Set(['enabled', 'offByBot']);
const JSONS: ReadonlySet<string> = new Set(['holds', 'authority', 'addresses', 'labels']);

const cell = (field: string, v: unknown): string | number | null =>
  v === null || v === undefined
    ? null
    : JSONS.has(field)
      ? JSON.stringify(v)
      : typeof v === 'boolean'
        ? Number(v)
        : (v as string | number);

export function storedOf(row: Row): Stored {
  const fields = Object.entries(COLUMNS).map(([field, column]): [string, unknown] => {
    const v = row[column];
    const isJson = JSONS.has(field) && typeof v === 'string';
    return [field, FLAGS.has(field) ? v === 1 : isJson ? (JSON.parse(v) as unknown) : v];
  });
  const cells: Record<string, unknown> = Object.fromEntries(fields);
  return { bot: row['bot'], slug: row['slug'], ...cells } as unknown as Stored;
}

export function findAutomation(r: Reader, { bot, slug }: AutomationId): Stored | null {
  const row = r.prepare('SELECT * FROM automations WHERE bot = ? AND slug = ?').get([bot, slug]);
  return row === undefined ? null : storedOf(row);
}
export function readStored(r: Reader, id: AutomationId): Stored {
  const found = findAutomation(r, id);
  if (found === null) throw new XinuError('not_found', 'no such automation');
  return found;
}
const LONGEST_STEM = 57;
/**
 * The place for new work of this short name. Where one has it that whoever asks may not hear of, the new one gets another,
 * the same each time, so that a call made again finds what it made, and nobody is told why.
 */
export function placeFor(r: Reader, id: AutomationId, shows: (s: Stored) => boolean): AutomationId {
  const there = findAutomation(r, id);
  if (there === null || shows(there)) return id;
  const slug = `${id.slug.slice(0, LONGEST_STEM)}-${sha256Hex(id.slug).slice(0, 6)}`;
  return placeFor(r, { bot: id.bot, slug }, shows);
}
export const automationsWhere = (
  r: Reader,
  where: string,
  p: readonly (string | number | null)[] = [],
): Stored[] => r.prepare(`SELECT * FROM automations WHERE ${where} ORDER BY bot, slug`).all(p).map(storedOf);

export function insertStored(t: Tx, a: Stored): void {
  const fields = Object.keys(COLUMNS) as Field[];
  t.prepare(
    `INSERT INTO automations (bot, slug, ${fields.map((f) => COLUMNS[f]).join(', ')})
     VALUES (?, ?, ${fields.map(() => '?').join(', ')})`,
  ).run([a.bot, a.slug, ...fields.map((f) => cell(f, a[f]))]);
}
export function patchStored(t: Tx, { bot, slug }: AutomationId, patch: Partial<Pick<Stored, Field>>): void {
  const fields = Object.keys(patch) as Field[];
  if (fields.length === 0) return;
  t.prepare(
    `UPDATE automations SET ${fields.map((f) => `${COLUMNS[f]} = ?`).join(', ')} WHERE bot = ? AND slug = ?`,
  ).run([...fields.map((f) => cell(f, patch[f])), bot, slug]);
}

/** Whose it is: of the talk that asked for it and of the one in which it works. */
export const audienceOf = (r: Reader, s: Pick<Stored, 'threadId' | 'originThread'>): Audience =>
  audienceOfThreads(r, [s.originThread, s.threadId]);
/** The talk in which this one may be spoken of, the one where it works before the one that asked. Null: there is none. */
export function talkOf(r: Reader, s: Pick<Stored, 'threadId' | 'originThread'>): string | null {
  const its = audienceOf(r, s);
  return (
    [s.threadId, s.originThread].find(
      (id) => id !== null && isSameAudience(audienceOfThreads(r, [id]), its),
    ) ?? null
  );
}

/**
 * Tells the apps that something about it is another than before. Of one that is private it is told in its talk, so no
 * other device hears its name.
 */
export function announce(t: Tx, id: AutomationId): void {
  const a = readStored(t, id);
  const threadId = audienceOf(t, a) === 'space' ? null : (talkOf(t, a) ?? a.threadId);
  t.append({
    type: 'automation.changed',
    ...(threadId === null ? {} : { threadId }),
    payload: {
      ...{ bot: a.bot, slug: a.slug, version: a.version, enabled: a.enabled, holds: a.holds },
      ...(a.approvedVersion === null ? {} : { approvedVersion: a.approvedVersion }),
    },
  });
}

export type OccurrenceState =
  'due' | 'gated_out' | 'running' | 'done' | 'nothing_to_do' | 'failed' | 'skipped' | 'coalesced';
/** Those with which an occurrence is over. */
export const OVER: readonly OccurrenceState[] = [
  ...(['gated_out', 'done', 'nothing_to_do', 'failed', 'skipped', 'coalesced'] as const),
];
/** A row of `occurrences`: one firing. */
export interface Occurrence {
  id: string;
  bot: string;
  slug: string;
  key: string;
  dueAt: number;
  state: OccurrenceState;
  foldedInto?: string;
  runId?: string;
  eventBlob?: string;
  reason?: string;
  startedAt?: number;
  endedAt?: number;
  labels?: Labels;
  /** Since when nobody can say whether what fired it still holds. */
  unknownSince?: number;
  /** When it was last asked in vain, and how often in a row since this Mac woke up or came back to the network. */
  unknownAt?: number;
  unknownTries?: number;
  /** Of a firing by hand: which version was wanted (`tappedOf`). Another one does not run in its place. */
  tapped?: string;
  createdAt: number;
}
export const occurrenceOf = (r: Row): Occurrence => ({
  ...{ id: String(r['id']), bot: String(r['bot']), slug: String(r['automation']) },
  ...{ key: String(r['trigger_key']), dueAt: Number(r['due_at']) },
  ...{ state: r['state'] as OccurrenceState, createdAt: Number(r['created_at']) },
  ...(r['folded_into'] === null ? {} : { foldedInto: String(r['folded_into']) }),
  ...(r['run_id'] === null ? {} : { runId: String(r['run_id']) }),
  ...(r['event_blob'] === null ? {} : { eventBlob: String(r['event_blob']) }),
  ...(r['reason'] === null ? {} : { reason: String(r['reason']) }),
  ...(r['started_at'] === null ? {} : { startedAt: Number(r['started_at']) }),
  ...(r['ended_at'] === null ? {} : { endedAt: Number(r['ended_at']) }),
  ...(r['labels'] === null ? {} : { labels: JSON.parse(String(r['labels'])) as Labels }),
  ...(r['unknown_since'] === null ? {} : { unknownSince: Number(r['unknown_since']) }),
  ...(r['unknown_at'] === null ? {} : { unknownAt: Number(r['unknown_at']) }),
  ...(r['unknown_tries'] === null ? {} : { unknownTries: Number(r['unknown_tries']) }),
  ...(r['tapped'] === null ? {} : { tapped: String(r['tapped']) }),
});
export const occurrencesWhere = (
  r: Reader,
  where: string,
  p: readonly (string | number | null)[] = [],
  order = 'due_at, id',
): Occurrence[] =>
  r.prepare(`SELECT * FROM occurrences WHERE ${where} ORDER BY ${order}`).all(p).map(occurrenceOf);
export function readOccurrence(r: Reader, id: string): Occurrence {
  const row = r.prepare('SELECT * FROM occurrences WHERE id = ?').get([id]);
  if (row === undefined) throw new XinuError('not_found', 'no such occurrence');
  return occurrenceOf(row);
}
