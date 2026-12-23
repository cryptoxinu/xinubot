import { existsSync, readFileSync } from 'node:fs';

/** The private words as written. Throws, with instructions and never a word, when there is no list. */
export function privateWords(path: string): string[] {
  const words = existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l !== '' && !l.startsWith('#'))
    : [];
  if (words.length > 0) return words;
  throw new Error(
    `The private word list is missing or empty: ${path}\n` +
      'Create it with one word or phrase a line: your names, employer, addresses, host names, project names.\n' +
      'It stays on this machine. XINU_PRIVATE_WORDS can name another file.',
  );
}

/** One spelling for all: no accents, no invisible characters, no wide letters, no capitals. Line ends stay. */
const plain = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .toUpperCase()
    .toLowerCase();

/** From this length a word also counts inside a longer one, such as a host or class name made of it. */
const LONG = 5;

/** Finds the words in a text and gives the lines, counted from 1. */
export function wordFinder(words: readonly string[]): (text: string) => number[] {
  const patterns = words.map((word) => {
    // The parts of a phrase may be joined in any way: by a line end, a hyphen or nothing at all.
    const parts = plain(word)
      .split(/[\s\-_.]+/)
      .filter((p) => p !== '')
      .map((p) => p.replace(/[*+?^${}()|[\]\\/]/g, '\\$&'));
    const body = parts.join('[\\s\\-_.]*');
    return parts.join('').length >= LONG ? body : `(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`;
  });
  const pattern = new RegExp(patterns.join('|'), 'gu');
  return (text) => {
    const seen = plain(text);
    const lines = new Set<number>();
    let line = 1;
    let at = 0;
    for (const m of seen.matchAll(pattern)) {
      for (; at < m.index; at++) if (seen[at] === '\n') line += 1;
      lines.add(line);
    }
    return [...lines];
  };
}
