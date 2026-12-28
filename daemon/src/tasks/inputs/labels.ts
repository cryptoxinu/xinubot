import { wordsOnly } from '../../memory/tombstones.ts';
import type { TaskInput } from '../schema/types.ts';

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

/**
 * Recognise the field before looking for numbers. Blank only its separator so positions in the answer
 * stay the same and the colon inside a time still joins its digits.
 */
export function numericText(words: string, fields: readonly Field[]) {
  const counts = new Set<number>();
  let text = words;
  for (const field of fields) {
    if (field.type !== 'number' && field.type !== 'money') continue;
    text = text.replace(prefixOf(field), (prefix: string, label: string, gap: string, at: number) => {
      if (field.type === 'number') counts.add(at + prefix.length);
      return label + ' ' + gap;
    });
  }
  return { text, counts };
}
