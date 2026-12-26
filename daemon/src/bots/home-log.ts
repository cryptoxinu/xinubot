import type { Origin } from '@xinu/proto';
import { type Reader, meta } from '../engine/rows.ts';
import type { Row, Tx } from '../store/index.ts';

export type Verb = 'create' | 'edit' | 'remove' | 'accept' | 'revert' | 'import' | 'forget';
export interface CommitInfo {
  commit: string;
  changeId: string;
  paths: string[];
  at: number;
}
export interface LoggedChange extends CommitInfo {
  verb: Verb;
  actor: string;
  origin: Origin;
  proposalId?: string;
  reverts?: string;
}

/** The commit in force; null before the first start has made one. */
export const headOf = (r: Reader): string | null => meta(r, 'home_commit');
/** The commit that the branch and the files on the disk are known to show. */
export const appliedOf = (r: Reader): string | null => meta(r, 'home_applied');
/** Set while a rewritten history takes the place of the old one: its commit. */
export const swapOf = (r: Reader): string | null => meta(r, 'home_swap');

export function setMeta(t: Tx, key: string, value: string | null, now: number): void {
  if (value === null) t.prepare('DELETE FROM meta WHERE key = ?').run([key]);
  else
    t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run([key, value, now]);
}

/** Commits made by hand of which something is known: the newest of them. */
type CommitList = 'home_left' | 'home_told' | 'home_sealed';
const MOST_LISTED = 2000;
export const listed = (r: Reader, key: CommitList): Set<string> =>
  new Set(JSON.parse(meta(r, key) ?? '[]') as string[]);
export function addListed(t: Tx, key: CommitList, commits: Iterable<string>, now: number): void {
  const all = new Set([...listed(t, key), ...commits]);
  setMeta(t, key, JSON.stringify([...all].slice(-MOST_LISTED)), now);
}

/** What a file on the disk still has to say in the place of the blob `written`: the vault has the values of it already. */
export interface OwedWords {
  path: string;
  written: string;
  text: string;
}
export const owedWords = (r: Reader): OwedWords[] =>
  JSON.parse(meta(r, 'home_words') ?? '[]') as OwedWords[];
export const setOwedWords = (t: Tx, words: readonly OwedWords[], now: number): void =>
  setMeta(t, 'home_words', words.length === 0 ? null : JSON.stringify(words), now);

export function logChange(t: Tx, c: LoggedChange & { runId?: string }): void {
  const row = t
    .prepare(
      `INSERT INTO home_changes (change_id, commit_id, verb, actor, origin, proposal_id, run_id, reverts, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING n`,
    )
    .get([
      ...[c.changeId, c.commit, c.verb, c.actor, c.origin],
      ...[c.proposalId ?? null, c.runId ?? null, c.reverts ?? null, c.at],
    ]);
  const put = t.prepare('INSERT INTO home_paths (path, n, created_at) VALUES (?, ?, ?)');
  for (const path of c.paths) put.run([path, Number(row?.['n']), c.at]);
}

function changeOf(r: Reader, row: Row): LoggedChange {
  const paths = r.prepare('SELECT path FROM home_paths WHERE n = ? ORDER BY path').all([row['n'] ?? 0]);
  return {
    ...{ commit: String(row['commit_id']), changeId: String(row['change_id']) },
    ...{ paths: paths.map((p) => String(p['path'])), at: Number(row['created_at']) },
    ...{ verb: row['verb'] as Verb, actor: String(row['actor']), origin: row['origin'] as Origin },
    ...(row['proposal_id'] === null ? {} : { proposalId: String(row['proposal_id']) }),
    ...(row['reverts'] === null ? {} : { reverts: String(row['reverts']) }),
  };
}

/** The changes of a file, or of all files of a folder, the newest first. */
export function changesOf(r: Reader, path: string, limit: number): LoggedChange[] {
  const folder = path.replace(/\/$/, '');
  return (
    r
      .prepare(
        `SELECT * FROM home_changes WHERE n IN (
         SELECT n FROM home_paths WHERE path = ?1 UNION SELECT n FROM home_paths WHERE path > ?2 AND path < ?3)
       ORDER BY n DESC LIMIT ?4`,
      )
      // '0' comes after '/', so these are the ends of everything below the folder.
      .all([folder, `${folder}/`, `${folder}0`, limit])
      .map((row) => changeOf(r, row))
  );
}
export function lastChangeOf(r: Reader, path: string): LoggedChange | null {
  const row = r
    .prepare(
      `SELECT c.* FROM home_paths AS p JOIN home_changes AS c ON c.n = p.n
       WHERE p.path = ? ORDER BY p.n DESC LIMIT 1`,
    )
    .get([path]);
  return row === undefined ? null : changeOf(r, row);
}

/** Where the text of a file has come from, in all its changes. */
export const originsOf = (r: Reader, path: string): Origin[] =>
  r
    .prepare(
      `SELECT DISTINCT c.origin FROM home_paths AS p JOIN home_changes AS c ON c.n = p.n WHERE p.path = ?`,
    )
    .all([path])
    .map((x) => x['origin'] as Origin);

/** The changes of a file with words of these origins, the newest first. */
export const changesFrom = (r: Reader, path: string, origins: readonly Origin[], limit: number): string[] =>
  r
    .prepare(
      `SELECT c.change_id FROM home_paths AS p JOIN home_changes AS c ON c.n = p.n
       WHERE p.path = ? AND c.origin IN (SELECT value FROM json_each(?)) ORDER BY c.n DESC LIMIT ?`,
    )
    .all([path, JSON.stringify(origins), limit])
    .map((x) => String(x['change_id']));

/** Our commits that changed a file after this one, or all of them. */
export const commitsSince = (r: Reader, path: string, commit: string | null): string[] =>
  r
    .prepare(
      `SELECT c.commit_id FROM home_paths AS p JOIN home_changes AS c ON c.n = p.n
       WHERE p.path = ? AND c.n > coalesce((SELECT n FROM home_changes WHERE commit_id = ?), 0) ORDER BY c.n DESC`,
    )
    .all([path, commit === null ? null : (findChange(r, commit)?.commit ?? commit)])
    .map((x) => String(x['commit_id']));

const MAX_REWRITES = 1000;
/** By change id or commit id. A commit from before a purge leads to its successor. */
export function findChange(r: Reader, id: string): LoggedChange | null {
  const find = r.prepare('SELECT * FROM home_changes WHERE change_id = ?1 OR commit_id = ?1');
  const next = r.prepare(
    'SELECT new_commit FROM commit_map WHERE old_commit = ? ORDER BY rowid DESC LIMIT 1',
  );
  let at = id;
  for (let i = 0; i < MAX_REWRITES; i++) {
    const row = find.get([at]);
    if (row !== undefined) return changeOf(r, row);
    const to = next.get([at]);
    if (to === undefined) return null;
    at = String(to['new_commit']);
  }
  return null;
}
