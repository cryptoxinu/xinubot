import { othersFirst } from '../../clock.ts';

/** A look may span many pages. Give other work a turn within it, outside any transaction. */
const AT_A_TIME = 200;

export async function* batchesOf<T>(items: readonly T[], signal?: AbortSignal): AsyncGenerator<T[]> {
  signal?.throwIfAborted();
  for (let at = 0; at < items.length; at += AT_A_TIME) {
    if (at > 0) {
      await othersFirst();
      signal?.throwIfAborted();
    }
    yield items.slice(at, at + AT_A_TIME);
  }
}
