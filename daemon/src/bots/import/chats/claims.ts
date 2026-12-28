import { createHash } from 'node:crypto';
import { asRead } from './reach.ts';
import type { OldMessage } from './recognise.ts';

/** So many bytes of a digest stand for each message. */
const SIZE = 8;

/** For each message a digest of all up to there: where two of them agree, they agree on all that comes before as well. */
function trailOf(said: readonly OldMessage[]): Buffer {
  const all = createHash('sha256');
  const trail = Buffer.alloc(said.length * SIZE);
  for (const [n, m] of said.entries()) {
    all.update(asRead(m));
    all
      .copy()
      .digest()
      .copy(trail, n * SIZE, 0, SIZE);
  }
  return trail;
}
/** Whether the one is how the other begins. */
function doAgree(a: Buffer, b: Buffer): boolean {
  const end = Math.min(a.length, b.length);
  return a.subarray(end - SIZE, end).equals(b.subarray(end - SIZE, end));
}

/**
 * For which conversation each key stands in one import. Some old assistants call every conversation the same, so two files
 * can have one key and say different things. The first one has it, and the other one is a conversation of its own.
 */
export class Claims {
  readonly #trails = new Map<string, Buffer>();

  has(key: string): boolean {
    return this.#trails.has(key);
  }
  /** Whether the key stands for a conversation that goes another way than this one. */
  differs(key: string, said: readonly OldMessage[]): boolean {
    const there = this.#trails.get(key);
    return there !== undefined && !doAgree(there, trailOf(said));
  }
  /** Takes the key for this conversation. False: it stands for another one. */
  takes(key: string, said: readonly OldMessage[]): boolean {
    const [there, trail] = [this.#trails.get(key), trailOf(said)];
    if (there !== undefined && !doAgree(there, trail)) return false;
    if (there === undefined || trail.length > there.length) this.#trails.set(key, trail);
    return true;
  }
}
