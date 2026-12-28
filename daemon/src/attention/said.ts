import type { Reader } from '../engine/rows.ts';
import type { ItemClass } from './classes.ts';
import type { Word } from './less.ts';

/** What the owner has said about things alike. Null: nothing. */
export function wordOf(
  r: Reader,
  c: Pick<ItemClass, 'space' | 'kind' | 'class'>,
): Exclude<Word, 'more'> | null {
  const row = r
    .prepare('SELECT word FROM attention_rates WHERE space = ? AND kind = ? AND class = ?')
    .get([c.space, c.kind, c.class]);
  return row === undefined ? null : row['word'] === 'never' ? 'never' : 'less';
}
