import { textHits } from './leak-rules.ts';
import type { Finding } from './lib.ts';
import { scanPieces } from './secrets.ts';

/**
 * Takes private text out of the file names in findings, as CI logs are public. Only the parts of a path that hit a
 * rule are hidden, so that the builder still finds the file.
 */
export function hideNames(
  found: readonly Finding[],
  isPrivate: (text: string) => boolean = () => false,
): Finding[] {
  const parts = [
    ...new Set(found.flatMap((f) => (f.file.startsWith('(') ? [] : [f.file, ...f.file.split('/')]))),
  ];
  const secret = new Set(
    scanPieces(parts.map((p, i) => ({ content: p, at: { file: String(i) }, lines: false }))).map(
      (f) => f.file,
    ),
  );
  const bad = new Set(
    parts.filter((p, i) => secret.has(String(i)) || textHits(p).length > 0 || isPrivate(p)),
  );
  return found.map((f) => {
    if (!bad.has(f.file)) return f;
    const shown = f.file.split('/').map((p) => (bad.has(p) ? '(hidden)' : p));
    // When only the whole path hits, no part of it can be shown alone.
    return { ...f, file: shown.includes('(hidden)') ? shown.join('/') : '(hidden)' };
  });
}
