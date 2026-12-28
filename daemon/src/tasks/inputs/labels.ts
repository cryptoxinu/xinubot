import { wordsOnly } from '../../memory/tombstones.ts';
import type { TaskInput } from '../schema/types.ts';
import { COUNT } from '../teach/checks.ts';

type Field = Pick<TaskInput, 'name' | 'type'>;

/** Match numeric input names word by word. Keep the original text for amounts and for the writer. */
export function labelOf(input: Field): RegExp {
  if (input.type !== 'money' && input.type !== 'number') return new RegExp(RegExp.escape(input.name), 'iu');
  const words = wordsOnly(input.name).split(' ');
  const form = words.map((word) => RegExp.escape(word)).join(String.raw`[^\p{L}\p{N}\p{M}]+`);
  return new RegExp(String.raw`(?<![\p{L}\p{N}\p{M}])${form}(?![\p{L}\p{N}\p{M}])`, 'giu');
}

export const prefixOf = (input: Field): RegExp =>
  new RegExp(String.raw`(${labelOf(input).source}\s*)[:–—-](\s*)`, 'giu');

/** Ignore units in a heading. Only an empty field can take a correction on the following line. */
export function startsField(words: string, afterPrefix: boolean): boolean {
  const heading = /^(\p{L}(?:[\p{L}\p{M}\p{Zs}\t'’-]|\([^()\r\n]*\))*)(?:[:–—]|[ \t]-)/u.exec(words);
  const name = heading?.[1]?.replaceAll(/\([^()]*\)/gu, '').trim();
  if (!name) return false;
  return !afterPrefix || !/^(?:correction|actually|update|korrektur)$/iu.test(name);
}

const COUNT_BEFORE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:\d+|${[...COUNT.keys()].join('|')})[\p{Zs}\t-]+$`,
  'iu',
);

/** Mark clause breaks and blank field separators without moving amounts or disturbing clock times. */
export function numericText(words: string, fields: readonly Field[]) {
  const counts = new Set<number>();
  const prefixes = new Map<number, number>();
  let text = words;
  for (const field of fields) {
    if (field.type !== 'number' && field.type !== 'money') continue;
    text = text.replace(prefixOf(field), (prefix: string, label: string, gap: string, at: number) => {
      // In "two passengers — 180 EUR" the noun finishes the count. It cannot introduce the price.
      if (field.type === 'number' && COUNT_BEFORE.test(words.slice(0, at))) return label + ';' + gap;
      prefixes.set(at, at + prefix.length);
      if (field.type === 'number') counts.add(at + prefix.length);
      return label + ' ' + gap;
    });
  }
  return { text, counts, prefixes };
}
