import type { Reader } from '../engine/rows.ts';
import { commandAt } from '../scheduler/triggers/file.ts';
import { type Link, isOnline } from './link.ts';

/** So many edits lie between two looks at a sheet at most. */
const MOST = 50;
/** Where a version of a sheet was found. `real` and `writtenAt`: of a file on this Mac. */
export interface FoundAt {
  tag: string;
  real?: string;
  writtenAt?: number;
}

/**
 * The runs of ours that have made this version of a sheet out of the one that the link has taken last. None when somebody
 * else has saved it since: then it is theirs.
 */
export function runsOfVersion(r: Reader, link: Link, { tag, real, writtenAt }: FoundAt): string[] {
  const { file, space } = link;
  const find = isOnline(file)
    ? r.prepare(
        `SELECT run_id, before_tag AS before FROM doc_edits
         WHERE path = ? AND online ->> '$.leftAs' = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
    : r.prepare(
        `SELECT run_id, old_blob AS before FROM kept_files
         WHERE ifnull(moved_to, path) = ? AND new_digest = ? AND state IN ('kept', 'written', 'crossed')
         ORDER BY id DESC LIMIT 1`,
      );
  const path = isOnline(file) ? `online:${file.account}/${file.fileId}` : real;
  if (path === undefined) return [];
  const runs: string[] = [];
  let at: unknown = tag;
  while (typeof at === 'string' && at !== link.tag && runs.length < MOST) {
    const row = find.get([path, at]);
    if (row === undefined) break;
    runs.push(String(row['run_id']));
    at = row['before'];
  }
  if (runs.length > 0 || writtenAt === undefined) return runs;
  const command = commandAt(r, space, writtenAt);
  return command === null ? [] : [command.run];
}
