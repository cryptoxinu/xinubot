/** The part of a usage row that says how much of the input came from the provider's cache. */
export interface Counted {
  input: number;
  cachedRead: number;
  cacheWrite: number;
  /** The provider stated no counts, and these are guesses. */
  estimated: boolean;
}

/** Cached tokens as a share of all input tokens. `unknown`: a row holds guesses, or there is none. */
export function cacheShare(rows: readonly Counted[]): number | 'unknown' {
  const all = rows.reduce((n, r) => n + r.input + r.cachedRead + r.cacheWrite, 0);
  if (all === 0 || rows.some((r) => r.estimated)) return 'unknown';
  return rows.reduce((n, r) => n + r.cachedRead, 0) / all;
}
