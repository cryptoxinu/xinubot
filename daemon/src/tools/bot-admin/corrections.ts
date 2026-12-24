import type { HomeKind } from '../../bots/home-paths.ts';
import { spaceOfLine } from '../../bots/file-spaces.ts';
import type { Reader } from '../../engine/rows.ts';

/**
 * The lines of `corrections.md` that are read in this space, null when there is none. A line that names no space is of
 * the only one that the bot has, and of none when it has two. What was said in a private chat stays there.
 */
export function correctionsIn(
  r: Reader,
  text: string,
  { space, works }: { space: string; works: readonly string[] },
): string | null {
  const ofOne = works.length === 1 ? (works[0] ?? null) : null;
  const lines = text
    .split('\n')
    .filter((l) => l.trim() !== '' && (spaceOfLine(l) ?? ofOne) === space && !isPrivate(r, l));
  return lines.length === 0 ? null : `${lines.join('\n')}\n`;
}

/** Whether one of the messages that a line names as its source stands in a chat that is private to a device. */
function isPrivate(r: Reader, line: string): boolean {
  const ids = [...line.matchAll(/\bmsg_[0-9A-Z]{26}\b/g)].map(([id]) => id);
  if (ids.length === 0) return false;
  const row = r
    .prepare(
      `SELECT 1 FROM messages m JOIN threads t ON t.id = m.thread_id
       WHERE t.private_to IS NOT NULL AND m.id IN (SELECT value FROM json_each(?)) LIMIT 1`,
    )
    .get([JSON.stringify(ids)]);
  return row !== undefined;
}

/** Each line says whose words it holds: `{src: ...; origin: untrusted}`. */
export const hasForeignLine = (kind: HomeKind | null, text: string): boolean =>
  kind === 'corrections' && /\borigin: (?:untrusted|imported)\b/.test(text);
