import { XinuError } from '../../errors.ts';
import { MAX_READ_BYTES } from './hash.ts';

export interface Edit {
  find: string;
  replace: string;
  all?: boolean;
}

/**
 * Every edit or none (rule 10). Each `find` stands there exactly once, unless `all` is set. What would come to more than
 * `max` bytes is refused before it is put together, for no tool could read it again.
 */
export function applyEdits(
  text: string,
  edits: readonly Edit[],
  max = MAX_READ_BYTES,
): { text: string; replacements: number } {
  let now = text;
  let replacements = 0;
  for (const [n, { find, replace, all = false }] of edits.entries()) {
    const parts = now.split(find);
    const count = parts.length - 1;
    const which = edits.length === 1 ? 'the text' : `the text of edit ${n + 1}`;
    if (count === 0)
      throw new XinuError(
        'invalid_argument',
        `${which} is not in the file; copy it exactly, with its blanks and line ends. Nothing was changed`,
      );
    if (count > 1 && !all)
      throw new XinuError(
        'invalid_argument',
        `${which} is there ${count} times; take more of the lines around it, or set all. Nothing was changed`,
      );
    const size = Buffer.byteLength(now) + count * (Buffer.byteLength(replace) - Buffer.byteLength(find));
    if (size > max)
      throw new XinuError(
        'invalid_argument',
        `with ${which} replaced the file would have ${size} bytes, and at most ${max} are written. Nothing was changed`,
      );
    now = parts.join(replace);
    replacements += count;
  }
  return { text: now, replacements };
}

const AROUND = 3;
const MAX_LINES = 400;

/** What the owner reads before a file of theirs is changed: the lines that go and come, with some around them. */
export function diffOf(before: string | null, after: string): string {
  const next = after.split('\n');
  if (before === null) return cut(['New file', ...next.map((l) => `+ ${l}`)]);
  const old = before.split('\n');
  let top = 0;
  while (top < old.length && top < next.length && old[top] === next[top]) top++;
  let end = 0;
  while (end < old.length - top && end < next.length - top && old.at(-1 - end) === next.at(-1 - end)) end++;
  const first = Math.max(0, top - AROUND);
  return cut([
    `From line ${first + 1}`,
    ...old.slice(first, top).map((l) => `  ${l}`),
    ...old.slice(top, old.length - end).map((l) => `- ${l}`),
    ...next.slice(top, next.length - end).map((l) => `+ ${l}`),
    ...old.slice(old.length - end, old.length - end + AROUND).map((l) => `  ${l}`),
  ]);
}
/** What is left out is said, so that nobody approves more than they see. */
const cut = (lines: string[]): string =>
  lines.length <= MAX_LINES
    ? lines.join('\n')
    : [...lines.slice(0, MAX_LINES), `(${lines.length - MAX_LINES} more lines are not shown here)`].join(
        '\n',
      );
