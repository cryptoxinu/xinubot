import { type Hash, createHash } from 'node:crypto';
import type { Reader } from '../../../engine/rows.ts';
import { digests } from '../../../memory/tombstones.ts';
import type { OldMessage } from './recognise.ts';

/** A message as the file has it, for a digest. */
export const asRead = ({ on, who, text }: OldMessage): string => JSON.stringify([on ?? null, who, text]);

/**
 * How far a conversation of a file has been read, with a digest of all of it up to there. It goes on from where it was, so
 * a long one is not read once more from its beginning with every write.
 */
export class Reach {
  readonly said: readonly OldMessage[];
  /** The digest of what is here of it, once that was found to be the same. */
  agreed: string | null = null;
  readonly #all: Hash = createHash('sha256');
  #count = 0;

  constructor(said: readonly OldMessage[]) {
    this.said = said;
  }

  get count(): number {
    return this.#count;
  }
  /** Up to so many of its messages. It never goes back. */
  to(count: number): this {
    for (const m of this.said.slice(this.#count, count)) this.#all.update(asRead(m));
    this.#count = Math.max(this.#count, Math.min(count, this.said.length));
    return this;
  }
  /** Of these messages alone, without a key. */
  get plain(): string {
    return this.#all.copy().digest('hex');
  }
  /** By which these messages are known again, with a key of this installation. */
  digest(r: Reader): string {
    return digests(r)(this.plain);
  }
}
