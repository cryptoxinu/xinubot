import type { Hit } from './store.ts';
import { fuse } from './vectors.ts';

/** Gives the vector of a question, or fails. It may be starting, gone, hung or missing. */
export type Embed = (text: string, signal: AbortSignal) => Promise<Float32Array>;

/**
 * Hybrid recall that never waits for the model longer than `deadlineMs` and never fails because of it: the full-text
 * result is there first, and the vectors only add to it.
 */
export async function recall(
  text: string,
  lexical: (text: string) => Hit[],
  vectors: (query: Float32Array) => Hit[],
  embed: Embed,
  deadlineMs: number,
): Promise<{ hits: Hit[]; by: 'hybrid' | 'text' }> {
  const words = lexical(text);
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(() => done(undefined), deadlineMs);
  });
  const asked = Promise.resolve()
    .then(() => embed(text, stop.signal))
    .catch(() => undefined);
  const q = await Promise.race([asked, late]);
  clearTimeout(timer);
  stop.abort();
  if (q === undefined) return { hits: words, by: 'text' };
  return {
    hits: fuse([
      { hits: words, weight: 1 },
      { hits: vectors(q), weight: 1 },
    ]),
    by: 'hybrid',
  };
}
