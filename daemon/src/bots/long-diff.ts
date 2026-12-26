import { sha256Hex } from '@xinu/proto/signing';

/** What goes to every device in an event and on a card. More than this is a file, which a device reads when it is looked at. */
const MOST_CHARS = 32_000;
const MOST_FILES = 200;

export const isLong = (diff: string): boolean => diff.length > MOST_CHARS;

/**
 * What the owner is shown of a change, and signs. In the place of a long text stands a short one that ends with the
 * digest of the whole, so a signature on the short one is one on all of it.
 */
export function shownDiff(whole: string, short: string): { diff: string; file: Uint8Array | null } {
  if (!isLong(whole)) return { diff: whole, file: null };
  const file = new TextEncoder().encode(whole);
  return {
    diff: `${short}\nThe whole text is a file of ${file.byteLength} bytes with the digest ${sha256Hex(file)}\n`,
    file,
  };
}

/** One line for each file. `diffs`: what `diffOf` wrote of it. */
export function linesOfFiles(diffs: readonly { path: string; diff: string }[]): string {
  const lines = diffs.slice(0, MOST_FILES).map(({ path, diff }) => {
    let [added, gone] = [-1, -1]; // The two lines above each file begin with the same signs.
    for (const line of diff.split('\n')) {
      if (line.startsWith('+')) added += 1;
      if (line.startsWith('-')) gone += 1;
    }
    return `${path}: ${added} lines added, ${gone} taken out`;
  });
  const more = diffs.length - lines.length;
  return `${lines.join('\n')}\n${more > 0 ? `and ${more} more files\n` : ''}`;
}
