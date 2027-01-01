import type { Tx } from '../store/index.ts';
import type { Reader } from './rows.ts';

// Null means shared. A missing referenced thread (0) must match no device.
const audience = `json_array(
  CASE WHEN a.origin_thread IS NOT NULL AND request.id IS NULL THEN 0 ELSE request.private_to END,
  CASE WHEN a.thread_id IS NOT NULL AND delivery.id IS NULL THEN 0 ELSE delivery.private_to END)`;
const threads = `LEFT JOIN threads request ON request.id = a.origin_thread
  LEFT JOIN threads delivery ON delivery.id = a.thread_id`;
const saved = "'automation_run_audience:' || o.id";

// A single known private owner can still see a removed automation from before per-run snapshots.
const legacy = `(SELECT m.value FROM meta m
  WHERE m.key = 'automation_audience:' || o.bot || '/' || o.automation
    AND (SELECT count(DISTINCT value) FROM json_each(m.value)) = 1)`;
// After creation has marked every prior run, membership no longer depends on wall-clock order.
const current = `(a.created_at <= o.created_at OR EXISTS (
  SELECT 1 FROM meta WHERE key = 'automation_boundary:' || a.bot || '/' || a.slug
  AND created_at = a.created_at))`;

export function markPriorRuns(t: Tx, a: { bot: string; slug: string; createdAt: number }): void {
  t.prepare(
    `INSERT INTO meta (key, value, created_at)
     SELECT ${saved}, coalesce(${legacy}, '[0]'), o.created_at FROM runs o
     WHERE o.bot = ? AND o.automation = ?
     ON CONFLICT(key) DO NOTHING`,
  ).run([a.bot, a.slug]);
  t.prepare(
    `INSERT INTO meta (key, value, created_at) VALUES (?, '1', ?)
     ON CONFLICT(key) DO UPDATE SET created_at = excluded.created_at`,
  ).run([`automation_boundary:${a.bot}/${a.slug}`, a.createdAt]);
}

/** Pin the audience to each originating run before its slug can be reused, even in the same
 * millisecond. A later hand-off can still spend against that run. Limits span all lifetimes. */
export function keepAutomationAudience(t: Tx, bot: string, slug?: string): void {
  const params = [bot, slug ?? null, slug ?? null];
  t.prepare(
    `INSERT INTO meta (key, value, created_at)
     SELECT ${saved}, ${audience}, a.created_at
     FROM automations a ${threads} JOIN runs o ON o.bot = a.bot AND o.automation = a.slug
     WHERE a.bot = ? AND (? IS NULL OR a.slug = ?) AND ${current}
     ON CONFLICT(key) DO NOTHING`,
  ).run(params);
  t.prepare(
    `INSERT INTO meta (key, value, created_at)
     SELECT 'automation_audience:' || a.bot || '/' || a.slug, ${audience}, a.created_at
     FROM automations a ${threads}
     WHERE a.bot = ? AND (? IS NULL OR a.slug = ?)
     ON CONFLICT(key) DO UPDATE SET value = (
       SELECT json_group_array(value) FROM (
         SELECT value FROM json_each(meta.value) UNION SELECT value FROM json_each(excluded.value)
       )
     )`,
  ).run(params);
}

// o is the originating run, never the time or thread of a later charge. Before snapshots,
// a private run alone can identify its owner only in the absence of other ownership records.
const runAudience = `coalesce(
  (SELECT value FROM meta WHERE key = ${saved}),
  (SELECT ${audience} FROM automations a ${threads}
   WHERE a.bot = o.bot AND a.slug = o.automation AND ${current}),
  (SELECT ${legacy} WHERE NOT EXISTS (SELECT 1 FROM automations WHERE bot = o.bot AND slug = o.automation)),
  (SELECT json_array(h.private_to) FROM threads h WHERE h.id = o.thread_id AND h.private_to IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM automations WHERE bot = o.bot AND slug = o.automation)
   AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'automation_audience:' || o.bot || '/' || o.automation)),
  '[0]')`;

/** Also check the run's own thread, which may since have been replaced for delivery. */
export const visibleOrigin = `o.thread_id IN (SELECT id FROM threads WHERE private_to IS NULL OR private_to = ?)
  AND NOT EXISTS (SELECT 1 FROM json_each(${runAudience}) WHERE value IS NOT NULL AND value IS NOT ?)`;

/** Whom something that was read may be told: all devices, one, or nobody where it cannot be said for whom it was. */
export type Audience = 'space' | 'nobody' | { device: string };

/** `owners`: null for shared, a device, or 0 for a thread that is gone. Two devices have nothing in common. */
function audienceOf(owners: readonly unknown[]): Audience {
  const [first, ...more] = new Set(owners.filter((x) => x !== null));
  if (first === undefined) return 'space';
  return more.length === 0 && typeof first === 'string' ? { device: first } : 'nobody';
}
const listed = (json: unknown): unknown[] => JSON.parse(String(json)) as unknown[];

/**
 * For whom a run works: by its thread and by those of the runs above it, and of an automation also by the thread that asked
 * for it, for its own is a shared one.
 */
export function audienceOfRun(r: Reader, runId: string): Audience {
  const rows = r
    .prepare(
      `WITH RECURSIVE up (id) AS (
         SELECT ?1 UNION SELECT j.value FROM up JOIN runs k ON k.id = up.id,
           json_each(json_array(k.parent_id, k.root_id)) j WHERE j.value IS NOT NULL)
       SELECT iif(w.id IS NULL, 0, w.private_to) AS owner,
         iif(o.automation IS NULL, '[]', ${runAudience}) AS asked
       FROM up LEFT JOIN runs o ON o.id = up.id LEFT JOIN threads w ON w.id = o.thread_id`,
    )
    .all([runId]);
  return audienceOf(rows.flatMap((x) => [x['owner'], ...listed(x['asked'])]));
}

/** Whose the talks of an automation are. Undefined: it has no row. */
function ownersOf(r: Reader, a: { bot: string; slug: string }): unknown[] | undefined {
  const row = r
    .prepare(`SELECT ${audience} AS owners FROM automations a ${threads} WHERE a.bot = ? AND a.slug = ?`)
    .get([a.bot, a.slug]);
  return row === undefined ? undefined : listed(row['owners']);
}
/** For whom an automation looks at something, without a run. */
export function audienceOfAutomation(r: Reader, a: { bot: string; slug: string }): Audience {
  const owners = ownersOf(r, a);
  return owners === undefined ? 'nobody' : audienceOf(owners);
}
/** Whether this device may be told of an automation. One without a row is of no private talk, and is not left out unsaid. */
export const showsAutomation = (r: Reader, a: { bot: string; slug: string }, deviceId: string): boolean =>
  (ownersOf(r, a) ?? []).every((owner) => owner === null || owner === deviceId);

const talkOwner = (id: string, talk: string): string =>
  `CASE WHEN ${id} IS NOT NULL AND ${talk}.id IS NULL THEN 0 ELSE ${talk}.private_to END`;
/** For whom a system is: by the talk that made it, and by that of its version in force. */
const systemOwners = `SELECT json_array(${talkOwner('s.thread_id', 'made')}, ${talkOwner('v.thread_id', 'changed')}) AS owners
  FROM systems s LEFT JOIN system_versions v ON v.bot = s.bot AND v.slug = s.slug AND v.digest = s.digest
  LEFT JOIN threads made ON made.id = s.thread_id LEFT JOIN threads changed ON changed.id = v.thread_id
  WHERE s.bot = ? AND s.slug = ?`;
/** The history of its files outlives a system, so it is written down for whom it has been. */
export function keepSystemAudience(t: Tx, { bot, slug }: { bot: string; slug: string }, now: number): void {
  const owners = t.prepare(systemOwners).get([bot, slug])?.['owners'];
  if (owners === undefined) return;
  t.prepare(
    `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = (SELECT json_group_array(value) FROM (
       SELECT value FROM json_each(meta.value) UNION SELECT value FROM json_each(excluded.value)))`,
  ).run([`system_audience:${bot}/${slug}`, String(owners), now]);
}

const FILE = /^bots\/([^/]+)\/(automations|systems)\/([^/]+)(?:\/|$)/;
const OWNERS: Readonly<Record<string, { now: string; kept: string }>> = {
  automations: {
    now: `SELECT ${audience} AS owners FROM automations a ${threads} WHERE a.bot = ? AND a.slug = ?`,
    kept: 'automation_audience',
  },
  systems: { now: systemOwners, kept: 'system_audience' },
};
/** The owners of what a file belongs to, as it is now and, where it is gone or `before`, as it was. */
function ownersOfFile(r: Reader, path: string, before: boolean): unknown[] {
  const [, bot, kind = '', slug] = FILE.exec(path) ?? [];
  const of = OWNERS[kind];
  if (bot === undefined || slug === undefined || of === undefined) return [];
  const now = r.prepare(of.now).get([bot, slug]);
  const kept = r.prepare('SELECT value FROM meta WHERE key = ?').get([`${of.kept}:${bot}/${slug}`]);
  return [
    ...(now === undefined ? [] : [now['owners']]),
    ...(before || now === undefined ? [kept?.['value']] : []),
  ].flatMap((x) => (x === undefined ? [] : listed(x)));
}
/**
 * Whether this device may read what `home/` holds of an automation or a system. `before`: also as it was, for one that is
 * shared now can have been private, and one that was removed stays with whom it was for. Any other file is neither's.
 */
export const showsFileOf = (r: Reader, path: string, deviceId: string, { before = false } = {}): boolean =>
  ownersOfFile(r, path, before).every((owner) => owner === null || owner === deviceId);
/**
 * Whether this device may have what a system keeps, as it is and as it was. Of one that nobody has written down it cannot be
 * said for whom it was, so it is kept from every device.
 */
export function showsSystem(r: Reader, s: { bot: string; slug: string }, deviceId: string): boolean {
  const owners = ownersOfFile(r, `bots/${s.bot}/systems/${s.slug}`, true);
  return owners.length > 0 && owners.every((owner) => owner === null || owner === deviceId);
}
/** Whether whoever reads along there may hear of this file of `home/`, by the automation or the system that it belongs to. */
export const mayHearFile = (r: Reader, there: Audience, path: string): boolean =>
  mayHear(there, audienceOf(ownersOfFile(r, path, false)));

/** For whom these talks are together. Null is none; one that is gone is nobody's. */
export function audienceOfThreads(r: Reader, ids: readonly (string | null)[]): Audience {
  const find = r.prepare('SELECT private_to FROM threads WHERE id = ?');
  return audienceOf(
    ids.flatMap((id) => {
      if (id === null) return [];
      const row = find.get([id]);
      return [row === undefined ? 0 : row['private_to']];
    }),
  );
}
/** Two that are nobody's have nothing in common. */
export const isSameAudience = (x: Audience, y: Audience): boolean =>
  typeof x === 'object' && typeof y === 'object' ? x.device === y.device : x === 'space' && y === 'space';
/** Whether whoever reads along there may hear of something that is for `of`. */
export const mayHear = (there: Audience, of: Audience): boolean =>
  of === 'space' || isSameAudience(there, of);

/** The reason of what ends with a device, as a hold of an automation has it too. */
export const DEVICE_GONE = 'device_removed';
/** Whether this is for a device alone that is no longer one of the owner's. One that was never there is no removed one. */
export const isOfRemoved = (r: Reader, its: Audience): boolean =>
  typeof its === 'object' &&
  r.prepare("SELECT 1 AS n FROM devices WHERE id = ? AND state <> 'enrolled'").get([its.device]) !==
    undefined;
/** Whether a run works for such a device: nobody could read what it says, answer it or stop it. */
export const isLeftRun = (r: Reader, runId: string): boolean => isOfRemoved(r, audienceOfRun(r, runId));

/** Only a current run carries current labels. Only shared work may use a name. */
export const awayAudience = `CASE WHEN o.automation IS NULL THEN 'other'
  WHEN NOT (${visibleOrigin}) THEN CASE
    WHEN NOT EXISTS (SELECT 1 FROM meta WHERE key = ${saved})
      AND EXISTS (SELECT 1 FROM automations a WHERE a.bot = o.bot AND a.slug = o.automation AND ${current})
    THEN 'current_private' ELSE 'private' END
  WHEN EXISTS (SELECT 1 FROM meta WHERE key = ${saved}) THEN 'removed'
  ELSE 'current' END`;

/** A signed limit reports the whole slug's spend, holds and pace. Never present a partial balance. */
export function showsAutomationLimit(r: Reader, bot: string, slug: string, deviceId: string): boolean {
  const owners = r
    .prepare(
      `SELECT j.value AS owner FROM automations a ${threads}, json_each(${audience}) j
       WHERE a.bot = ? AND a.slug = ?
       UNION SELECT j.value FROM meta m, json_each(m.value) j WHERE m.key = ?
       UNION SELECT h.private_to FROM threads h JOIN runs o ON o.thread_id = h.id
       WHERE h.private_to IS NOT NULL AND o.bot = ? AND o.automation = ?
       UNION SELECT j.value FROM runs o, json_each(${runAudience}) j WHERE o.bot = ? AND o.automation = ?`,
    )
    .all([bot, slug, `automation_audience:${bot}/${slug}`, bot, slug, bot, slug]);
  return owners.length > 0 && owners.every((x) => x['owner'] === null || x['owner'] === deviceId);
}
