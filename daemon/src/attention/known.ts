import type { KnownLine } from '../memory/known-lines.ts';
import type { Reader } from '../engine/rows.ts';
import { classOf } from './classes.ts';

/** What the owner wants less of, as a line of what the bots know, each with the way back (rule 11). */
export const knownWords = (r: Reader, of: { space: string; bot: string | null }): KnownLine[] =>
  r
    .prepare(
      'SELECT class, word, created_at FROM attention_rates WHERE space = ? ORDER BY created_at DESC, class',
    )
    .all([of.space])
    .flatMap((row) => {
      const id = String(row['class']);
      const work = classOf(r, id)?.of;
      // Work that is gone says nothing any more.
      if (work === undefined || (of.bot !== null && work.bot !== of.bot)) return [];
      const how = row['word'] === 'never' ? 'never come with a notification' : 'come without a notification';
      return [
        {
          ...{ id: `attention:${id}`, at: Number(row['created_at']) },
          text: `Results of “${work.slug.replaceAll('-', ' ')}” ${how}.`,
          undo: { route: 'POST /attention/less', body: { itemId: id, word: 'more' } },
        },
      ];
    });
