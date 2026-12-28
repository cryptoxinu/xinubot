import { wordsOnly } from '../../memory/tombstones.ts';
import type { TaskInput } from '../schema/types.ts';
import { COUNT } from '../teach/checks.ts';
import { meant } from '../teach/words.ts';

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

/** Only a correction about the same subject can continue an empty field. */
export function startsField(words: string, previous: Field | undefined, fields: readonly Field[]): boolean {
  const heading = /^(\p{L}(?:[\p{L}\p{M}\p{Zs}\t'’-]|\([^()\r\n]*\))*)(?:[:–—]|[ \t]-)/u.exec(words);
  if (!heading?.[1]) return false;
  const title = heading[1];
  const name = title.replaceAll(/\([^()]*\)/gu, '').trim();
  if (!previous || !/^(?:correction|actually|update|korrektur)$/iu.test(name)) return true;
  // The subject can be in parentheses or after the heading. Stop at the value or the next clause.
  const [lead] = words.slice(heading[0].length).split(/[\d,;.!?？\r\n]/u, 1);
  const topic = meant(`${title} ${lead}`);
  const current = meant(previous.name);
  return fields.some((field) => [...meant(field.name)].some((w) => topic.has(w) && !current.has(w)));
}

const COUNT_BEFORE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:\d+|${[...COUNT.keys()].join('|')})[\p{Zs}\t-]+$`,
  'iu',
);

/** Mark clause breaks and blank field separators without moving amounts or disturbing clock times. */
export function numericText(words: string, fields: readonly Field[]) {
  const counts = new Set<number>();
  const prefixes = new Set<number>();
  const afterPrefix = new Map<number, Field>();
  let text = words;
  for (const field of fields) {
    if (field.type !== 'number' && field.type !== 'money') continue;
    text = text.replace(prefixOf(field), (prefix: string, label: string, gap: string, at: number) => {
      // In "two passengers — 180 EUR" the noun finishes the count. It cannot introduce the price.
      if (field.type === 'number' && COUNT_BEFORE.test(words.slice(0, at))) return label + ';' + gap;
      prefixes.add(at);
      afterPrefix.set(at + prefix.length, field);
      if (field.type === 'number') counts.add(at + prefix.length);
      return label + ' ' + gap;
    });
  }
  return { text, counts, prefixes, afterPrefix };
}
