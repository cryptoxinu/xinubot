import { join } from 'node:path';
import { putNotice } from '../engine/health.ts';
import type { Tx } from '../store/index.ts';
import { saysArchived } from './bot-file.ts';
import type { Ends } from './ends.ts';
import { Repository } from './git/branch.ts';
import { readCommit } from './git/commits.ts';
import { filesUnder } from './git/trees.ts';
import type { Roster } from './roster.ts';

/** The bots that are put away at this commit of a `home/`, which a newer build may have written. */
export function awayAt(home: string, commit: string): string[] {
  const { objects } = new Repository(join(home, '.git'));
  return [...filesUnder(objects, readCommit(objects, commit).tree, 'bots')]
    .flatMap(([path, oid]) => {
      const bot = /^bots\/([^/]+)\/BOT\.yaml$/.exec(path)?.[1];
      return bot !== undefined && saysArchived(objects.body(oid, 'blob').toString('utf8')) ? [bot] : [];
    })
    .sort();
}

/** The owner had put these away in the data that a way back has put aside (R-542). */
export function putAwayAgain(
  t: Tx,
  { roster, ends }: { roster: Pick<Roster, 'find'>; ends: Pick<Ends, 'archive'> },
  slugs: readonly string[],
): void {
  for (const slug of slugs) {
    const bot = roster.find(t, slug);
    // One whose file cannot be read does not work either.
    if (bot === null || bot.file === null || bot.state === 'archived') continue;
    if (!bot.rights.primary) {
      ends.archive(t, slug, true, { kind: 'system', job: 'way_back' });
      continue;
    }
    // There has to be one, and which it is stands in the older data.
    putNotice(t, {
      code: 'bot_not_put_away',
      text: `You had put “${bot.file.name}” away after the update. In the data of before it is your first bot, so it works again. Make another one the first and put it away once more if you want.`,
    });
  }
}
