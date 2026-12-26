import type { Tx } from '../store/index.ts';
import type { CommitInfo, HomeFile } from './home-repo.ts';

/**
 * Writes down which starter a bot came from, and each of its files as it was given. The file in `home/` changes from then
 * on, and a purge can write its history anew, so nothing else would tell later what was ours (R-567).
 */
export function recordGiven(
  t: Tx,
  o: { bot: string; starter: string; version: string; files: readonly HomeFile[]; made: CommitInfo },
): void {
  const root = `bots/${o.bot}/`;
  const put = t.prepare(
    `INSERT INTO shipped_parts (bot, part, recipe, version, given, change_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const { path, text } of o.files)
    if (path.startsWith(root))
      put.run([
        ...[o.bot, path.slice(root.length), o.starter, o.version],
        ...[text ?? '', o.made.changeId, o.made.at],
      ]);
}
