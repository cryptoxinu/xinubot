/**
 * Reads what the stock relay answers to a new connection, up to its word on the caller's key and not a byte further.
 * The words are `FrameType` in `iroh-relay/src/protos/common.rs` of the pinned release; `image.sh` tries them for real.
 */
const CHALLENGE = 0;
const CONFIRMED = 2;
const BINARY = 2;
/** The head of the answer and the few small frames of the handshake. */
const MAX_HANDSHAKE = 4096;

export type Word = 'admitted' | 'refused' | null;

export class Proof {
  #seen: Buffer = Buffer.alloc(0);
  #isInFrames = false;

  /** Null while nothing has been decided. */
  read(piece: Buffer): Word {
    this.#seen = Buffer.concat([this.#seen, piece]);
    if (!this.#isInFrames) {
      const end = this.#seen.indexOf('\r\n\r\n');
      if (end < 0) return this.#wait();
      if (!this.#seen.subarray(0, 12).toString('latin1').startsWith('HTTP/1.1 101')) return 'refused';
      this.#seen = this.#seen.subarray(end + 4);
      this.#isInFrames = true;
    }
    while (this.#seen.length >= 2) {
      const [first = 0, second = 0] = this.#seen;
      // The relay's own words are small. A long or a masked frame is none of them.
      if (second >= 126) return 'refused';
      if (this.#seen.length < 2 + second) return this.#wait();
      const kind = this.#seen[2];
      if ((first & 0x0f) === BINARY && kind !== CHALLENGE) return kind === CONFIRMED ? 'admitted' : 'refused';
      this.#seen = this.#seen.subarray(2 + second);
    }
    return this.#wait();
  }

  #wait(): Word {
    return this.#seen.length > MAX_HANDSHAKE ? 'refused' : null;
  }
}
