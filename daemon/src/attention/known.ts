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
      const c = classOf(r, id);
      // Work that is gone says nothing any more.
      if (c === null || (of.bot !== null && c.of !== null && c.of.bot !== of.bot)) return [];
      const how = row['word'] === 'never' ? 'never come with a notification' : 'come without a notification';
      const what =
        c.of === null
          ? `What I notice about ${c.who === null ? 'things like that' : `“${c.who}”`} will`
          : `Results of “${c.of.slug.replaceAll('-', ' ')}”`;
      return [
        {
          ...{ id: `attention:${id}`, at: Number(row['created_at']) },
          text: `${what} ${how}.`,
          undo: { route: 'POST /attention/less', body: { itemId: id, word: 'more' } },
        },
      ];
    });
