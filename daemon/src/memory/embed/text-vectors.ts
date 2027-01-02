import { createHash } from 'node:crypto';
import type { Clock } from '../../ports.ts';
import { isVector } from '../retrieve/vectors.ts';
import type { Embedder } from '../types.ts';

const MOST_KEPT = 512;
const MOST_TEXTS = 64;
const MOST_CHARS = 1_000;

/** For another part that compares short texts, such as a message with the lines of the skills. */
export interface TextVectors {
  /**
   * One vector for each text, in order, for `cosine`; at most 64 texts, of which the first 1,000 characters count. Null
   * when they are not there in that time, or when this build has no model: the caller goes on without them.
   */
  of(texts: readonly string[], withinMs: number): Promise<Int8Array[] | null>;
}

/** Vectors stay in memory by the digest of their text, so that lines that are always the same are made once. */
export class CachedVectors implements TextVectors {
  readonly #p: { clock: Clock; embedder: () => Embedder };
  readonly #kept = new Map<string, Int8Array>();

  constructor(p: { clock: Clock; embedder: () => Embedder }) {
    this.#p = p;
  }

  async of(texts: readonly string[], withinMs: number): Promise<Int8Array[] | null> {
    if (texts.length > MOST_TEXTS) return null;
    const embedder = this.#p.embedder();
    const short = texts.map((t) => t.slice(0, MOST_CHARS));
    const keys = short.map((t) => createHash('sha256').update(`${embedder.model}\n${t}`).digest('base64'));
    const missing = new Map(
      keys.flatMap((k, i) => (this.#kept.has(k) ? [] : [[k, short[i] ?? ''] as const])),
    );
    const have = new Map(keys.flatMap((k) => (missing.has(k) ? [] : [[k, this.#kept.get(k)] as const])));
    if (missing.size > 0) {
      const made = await this.#made([...missing.values()], withinMs);
      if (made === null) return null;
      for (const [i, k] of [...missing.keys()].entries()) have.set(k, made[i]);
    }
    const out = keys.map((k) => have.get(k)).filter(isVector);
    if (out.length < keys.length) return null;
    // Used last, forgotten last.
    for (const [i, k] of keys.entries()) {
      this.#kept.delete(k);
      this.#kept.set(k, out[i] as Int8Array);
    }
    for (const k of this.#kept.keys()) {
      if (this.#kept.size <= MOST_KEPT) break;
      this.#kept.delete(k);
    }
    return out;
  }

  async #made(texts: string[], withinMs: number): Promise<Int8Array[] | null> {
    const stop = new AbortController();
    let timer: { cancel(): void } | undefined;
    const late = new Promise<null>((done) => {
      timer = this.#p.clock.setTimer(withinMs, () => done(null));
    });
    const asked = Promise.resolve()
      .then(() => this.#p.embedder().embed(texts, stop.signal))
      .catch(() => null);
    try {
      return await Promise.race([asked, late]);
    } finally {
      timer?.cancel();
      stop.abort();
    }
  }
}
