import { readBody } from './extract.ts';

/** So many of the newest sent mails say how the owner ends them. */
export const LOOKED_AT = 20;
/** A block that ends so many of them was not written for one reader. */
const REPEATED = 5;
const MOST_LINES = 15;

/** The block of the provider as plain text (rule 18). */
export function plainBlock(html: string): string | null {
  const { text } = readBody({ html, text: null, cut: false });
  return text === '' ? null : text;
}

const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');

/**
 * The closing lines that several of these mails share, the longest run first. A name alone below a mail is how the owner
 * ends it, and stays; two lines and more are a block.
 */
export function repeatedBlock(texts: readonly string[]): string[] {
  const all = texts.map(linesOf);
  for (let n = MOST_LINES; n >= 2; n -= 1) {
    const counted = new Map<string, number>();
    for (const lines of all) {
      if (lines.length <= n) continue;
      const end = lines.slice(-n).join('\n');
      counted.set(end, (counted.get(end) ?? 0) + 1);
    }
    const [best] = [...counted].sort((a, b) => b[1] - a[1]);
    if (best !== undefined && best[1] >= REPEATED) return best[0].split('\n');
  }
  return [];
}

/** Cuts what follows `-- `, the block of the provider and the lines that end the owner's mails again and again. */
export function withoutBlock(blocks: readonly (readonly string[])[]): (text: string) => string {
  return (text) => {
    const lines = text.split('\n');
    // Some programs lose the space behind the two dashes.
    const mark = lines.findIndex((l) => /^--\s?$/.test(l));
    let kept = mark < 0 ? lines : lines.slice(0, mark);
    for (const block of blocks) kept = cutEnd(kept, block);
    return kept.join('\n').trim();
  };
}
function cutEnd(lines: readonly string[], block: readonly string[]): string[] {
  let at = lines.length;
  for (const wanted of block.toReversed()) {
    while (at > 0 && lines[at - 1]?.trim() === '') at -= 1;
    if (at === 0 || lines[at - 1]?.trim() !== wanted) return [...lines];
    at -= 1;
  }
  return block.length === 0 ? [...lines] : lines.slice(0, at);
}
export const blockLines = (block: string | null): string[] => (block === null ? [] : linesOf(block));
