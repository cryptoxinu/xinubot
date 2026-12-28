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

/** A heading may abbreviate a field and qualify it in parentheses. A correction continues the open field. */
export function startsField(words: string): boolean {
  const heading = /^\s*(\p{L}(?:[\p{L}\p{M}\p{Zs}\t'’-]|\([^()\r\n]*\))*)(?:[:–—]|[ \t]-)/u.exec(words);
  const name = heading?.[1]?.trim();
  return name !== undefined && !/^(?:correction|actually|update|korrektur)$/iu.test(name);
}

const COUNT_BEFORE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:\d+|${[...COUNT.keys()].join('|')})[\p{Zs}\t-]+$`,
  'iu',
);

/** Mark clause breaks and blank field separators without moving amounts or disturbing clock times. */
export function numericText(words: string, fields: readonly Field[]) {
  const counts = new Set<number>();
  const prefixes = new Set<number>();
  let text = words;
  for (const field of fields) {
    if (field.type !== 'number' && field.type !== 'money') continue;
    text = text.replace(prefixOf(field), (prefix: string, label: string, gap: string, at: number) => {
      // In "two passengers — 180 EUR" the noun finishes the count. It cannot introduce the price.
      if (field.type === 'number' && COUNT_BEFORE.test(words.slice(0, at))) return label + ';' + gap;
      prefixes.add(at);
      if (field.type === 'number') counts.add(at + prefix.length);
      return label + ' ' + gap;
    });
  }
  return { text, counts, prefixes };
}
