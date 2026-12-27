const LEAST = 65_536;

/** Puts what comes in pieces into one buffer, so that nobody can make us keep millions of small ones. */
export class OneBuffer {
  #all = Buffer.alloc(0);
  #length = 0;

  add(piece: Uint8Array): void {
    const needed = this.#length + piece.length;
    if (needed > this.#all.length) {
      const wider = Buffer.allocUnsafeSlow(Math.max(needed, this.#all.length * 2, LEAST));
      wider.set(this.bytes);
      this.#all = wider;
    }
    this.#all.set(piece, this.#length);
    this.#length = needed;
  }
  get bytes(): Buffer {
    return this.#all.subarray(0, this.#length);
  }
}
