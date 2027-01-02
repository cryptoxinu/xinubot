import { MOST_STARTS } from '../../bots/import/registry.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Row, Tx } from '../../store/index.ts';
import type { TrustReport } from './types.ts';

/**
 * `offered`: its copy is here and waits for the owner. `previous`: the version before. `files_changed`: it was installed,
 * and its files are not those that the owner signed.
 */
export type PlugInState = 'offered' | 'installed' | 'previous' | 'files_changed';
export interface PlugIn {
  id: string;
  digest: string;
  state: PlugInState;
  /** The import whose report tells of it. */
  importId: string;
  /** The digest of each skill by its name. */
  skills: Readonly<Record<string, string>>;
  changedAt: number | null;
  createdAt: number;
}

const plugInOf = (x: Row): PlugIn => ({
  ...{ id: String(x['id']), digest: String(x['digest']), state: x['state'] as PlugInState },
  ...{ importId: String(x['import_id']), createdAt: Number(x['created_at']) },
  skills: JSON.parse(String(x['skills'])) as Record<string, string>,
  changedAt: x['changed_at'] === null ? null : Number(x['changed_at']),
});
export const allPlugIns = (r: Reader): PlugIn[] =>
  r.prepare('SELECT * FROM extensions ORDER BY id, created_at, digest').all().map(plugInOf);
export const versionsOf = (r: Reader, id: string): PlugIn[] =>
  r.prepare('SELECT * FROM extensions WHERE id = ? ORDER BY created_at, digest').all([id]).map(plugInOf);
/** The version that is installed, whether its files are whole or not. */
export const isCurrent = (p: PlugIn): boolean => p.state === 'installed' || p.state === 'files_changed';
export const currentOf = (r: Reader, id: string): PlugIn | null => versionsOf(r, id).find(isCurrent) ?? null;

export function offerPlugIn(
  t: Tx,
  p: Pick<PlugIn, 'id' | 'digest' | 'importId' | 'skills'>,
  at: number,
): void {
  // A version that is here already keeps its place until the owner has signed.
  t.prepare(
    `INSERT INTO extensions (id, digest, state, import_id, skills, created_at) VALUES (?, ?, 'offered', ?, ?, ?)
     ON CONFLICT (id, digest) DO UPDATE SET import_id = excluded.import_id WHERE state = 'offered'`,
  ).run([p.id, p.digest, p.importId, JSON.stringify(p.skills), at]);
}
/** Drops all but one of those that wait for the owner. */
export function dropOffered(t: Tx, id: string, but = ''): void {
  t.prepare("DELETE FROM extensions WHERE id = ? AND digest <> ? AND state = 'offered'").run([id, but]);
}
export function dropVersion(t: Tx, p: Pick<PlugIn, 'id' | 'digest' | 'state'>): void {
  t.prepare('DELETE FROM extensions WHERE id = ? AND digest = ? AND state = ?').run([
    p.id,
    p.digest,
    p.state,
  ]);
}
export function dropPlugIn(t: Tx, id: string): void {
  t.prepare('DELETE FROM extensions WHERE id = ?').run([id]);
}

/** Puts one version in the place of the one that is installed, which stays as the one before when its files are whole. */
export function installPlugIn(t: Tx, p: Pick<PlugIn, 'id' | 'digest' | 'importId'>): void {
  const set = t.prepare('UPDATE extensions SET state = ? WHERE id = ? AND digest = ?');
  const current = currentOf(t, p.id);
  // Each place holds one version, so this one leaves the place that it had before the others move.
  set.run(['offered', p.id, p.digest]);
  if (current !== null && current.digest !== p.digest) {
    t.prepare("DELETE FROM extensions WHERE id = ? AND state = 'previous'").run([p.id]);
    if (current.state === 'installed') set.run(['previous', p.id, current.digest]);
    else t.prepare('DELETE FROM extensions WHERE id = ? AND digest = ?').run([p.id, current.digest]);
  }
  t.prepare(
    `UPDATE extensions SET state = 'installed', import_id = ?, changed_at = NULL WHERE id = ? AND digest = ?`,
  ).run([p.importId, p.id, p.digest]);
}
/**
 * Counts unfinished fetches since the plug-in went off. A crash leaves the count in the import report.
 * Refuse another start at the limit without counting an attempt that never began.
 */
export function countFetch(t: Tx, { importId, changedAt }: PlugIn, by: 1 | -1): boolean {
  const row = t.prepare("SELECT report -> '$.fetches' AS f FROM imports WHERE id = ?").get([importId]);
  const f = JSON.parse(String(row?.['f'] ?? '{}')) as { of?: number; begun?: number };
  const before = f.of === changedAt ? (f.begun ?? 0) : 0;
  if (by === 1 && before >= MOST_STARTS) return false;
  const begun = Math.max(0, before + by);
  if (begun === 0)
    t.prepare("UPDATE imports SET report = json_remove(report, '$.fetches') WHERE id = ?").run([importId]);
  else
    t.prepare(
      "UPDATE imports SET report = json_set(report, '$.fetches', json_object('of', ?, 'begun', ?)) WHERE id = ?",
    ).run([changedAt, begun, importId]);
  return true;
}

/** False when it is no longer the one that is installed. */
export const spoilPlugIn = (t: Tx, p: Pick<PlugIn, 'id' | 'digest'>, at: number): boolean =>
  t
    .prepare(
      `UPDATE extensions SET state = 'files_changed', changed_at = ? WHERE id = ? AND digest = ? AND state = 'installed'`,
    )
    .run([at, p.id, p.digest]).changes > 0;

/** Whether the owner was shown this commit of it before, whatever they said to it. */
export const wasShown = (r: Reader, id: string, commit: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM imports WHERE kind = 'extension' AND report ->> '$.id' = ? AND report ->> '$.git.commit' = ?`,
    )
    .get([id, commit]) !== undefined;

/** What its import said of it, or null when that is gone. */
export function reportOf(r: Reader, importId: string): TrustReport | null {
  const row = r.prepare("SELECT report FROM imports WHERE id = ? AND kind = 'extension'").get([importId]);
  const report = JSON.parse(String(row?.['report'] ?? '{}')) as Partial<TrustReport> & { fetches?: unknown };
  delete report.fetches;
  return Array.isArray(report.items) ? (report as TrustReport) : null;
}
