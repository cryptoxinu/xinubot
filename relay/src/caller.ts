/**
 * Reads which key a caller names in its answer to the relay's challenge, the first thing that it says. The relay checks
 * the signature beside it, so once the relay lets the caller in the key is proven. `ClientAuth` in
 * `iroh-relay/src/protos/handshake.rs` of the pinned release; `image.sh` tries it for real.
 */
const FINAL_BINARY = 0x82;
const MASKED = 0x80;
const AUTH = 1;
const KEY_BYTES = 32;
/** The kind, the key, and the signature behind its length. */
const AUTH_BYTES = 1 + KEY_BYTES + 1 + 64;
const HEAD_BYTES = 6;

export class Caller {
  #seen: Buffer = Buffer.alloc(0);
  /** In hexadecimal, or null for a caller who has said nothing yet, or something else. */
  key: string | null = null;
  #isOver = false;

  read(piece: Buffer): void {
    if (this.#isOver) return;
    this.#seen = Buffer.concat([this.#seen, piece]);
    if (this.#seen.length < HEAD_BYTES + AUTH_BYTES) return;
    this.#isOver = true;
    const [first, second] = this.#seen;
    const mask = this.#seen.subarray(2, HEAD_BYTES);
    const body = this.#seen
      .subarray(HEAD_BYTES, HEAD_BYTES + AUTH_BYTES)
      .map((b, i) => b ^ (mask[i % 4] ?? 0));
    this.#seen = Buffer.alloc(0);
    if (first !== FINAL_BINARY || second !== (MASKED | AUTH_BYTES) || body[0] !== AUTH) return;
    this.key = Buffer.from(body.subarray(1, 1 + KEY_BYTES)).toString('hex');
  }
}
