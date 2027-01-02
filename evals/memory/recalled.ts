import { plain } from '../../daemon/src/memory/tombstones.ts';

const unescaped = (text: string): string =>
  text.replaceAll('&quot;', '"').replaceAll('&#124;', '|').replaceAll('&gt;', '>').replaceAll('&lt;', '<');

/**
 * What stands in the block of recalled things that a model was given, one text for each item in its order: the value and
 * its reason. Empty when there is no block. The other half of `lineOf` in the daemon.
 */
export function recalledIn(request: string): string[] {
  const block = [...request.matchAll(/<recall items="\d+">\n([\s\S]*?)\n<\/recall>/g)].at(-1)?.[1] ?? '';
  return block
    .split('\n')
    .filter((line) => line.startsWith('- ['))
    .map((line) =>
      line
        .split(' | ')
        .flatMap((part) => /^(?:because )?"(.*)"$/.exec(part)?.[1] ?? [])
        .map(unescaped)
        .join(' '),
    );
}

/** Whether one of the first so many items says it. */
export const holdsWithin = (items: readonly string[], value: string, most: number): boolean =>
  items.slice(0, most).some((i) => plain(i).includes(plain(value)));
