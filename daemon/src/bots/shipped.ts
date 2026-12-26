import type { Tx } from '../store/index.ts';
import type { CommitInfo, HomeFile } from './home-repo.ts';

/** The starter that a bot is made from, as it was when the owner was asked. */
export interface FromStarter {
  slug: string;
  version: string;
  /** Its own words, where those of the owner stand below them. */
  soul?: string;
}

/**
 * Writes down which starter a bot came from, and each of its files as it was given. The file in `home/` changes from then
 * on, and a purge can write its history anew, so nothing else would tell later what was ours (R-567).
 */
export function recordGiven(
  t: Tx,
  o: { bot: string; starter: FromStarter; files: readonly HomeFile[]; made: CommitInfo },
): void {
  const root = `bots/${o.bot}/`;
  const { slug, version, soul } = o.starter;
  const put = t.prepare(
    `INSERT INTO shipped_parts (bot, part, recipe, version, given, change_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const { path, text } of o.files) {
    if (!path.startsWith(root)) continue;
    const part = path.slice(root.length);
    const given = part === 'SOUL.md' ? (soul ?? text) : text;
    put.run([...[o.bot, part, slug, version], ...[given ?? '', o.made.changeId, o.made.at]]);
  }
}
