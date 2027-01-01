/* Sound inside the daemon: 16-bit samples of one channel, the lower byte first. A line works with 16,000 a second. */

export const RATE = 16_000;
/** Of 20 ms, the smallest piece that a line takes. */
export const PIECE = (RATE / 50) * 2;

const clip = (x: number): number => Math.max(-32_768, Math.min(32_767, Math.round(x)));
const samples = (pcm: Uint8Array): DataView => new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength & ~1);

export const msOf = (bytes: number, rate = RATE): number => (bytes / 2 / rate) * 1000;
export const bytesOf = (ms: number, rate = RATE): number => Math.round((ms * rate) / 1000) * 2;

/**
 * Brings sound from one rate to another, piece by piece without a click between them. Going down, each sample is the mean
 * of those it stands for, so that no whistle comes in from above.
 */
export class Resampler {
  readonly #step: number;
  /** Where the next sample lies, counted from the first one that is kept. */
  #at = 0;
  #rest: number[] = [];

  constructor(from: number, to: number) {
    this.#step = from / to;
  }
  take(pcm: Uint8Array): Uint8Array {
    if (this.#step === 1) return pcm;
    const view = samples(pcm);
    const all = this.#rest;
    for (let i = 0; i < view.byteLength; i += 2) all.push(view.getInt16(i, true));
    const width = Math.max(1, this.#step);
    const out: number[] = [];
    for (; this.#at + width + 1 <= all.length; this.#at += this.#step)
      out.push(clip(mean(all, this.#at, width)));
    const gone = Math.min(Math.floor(this.#at), all.length);
    this.#rest = all.slice(gone);
    this.#at -= gone;
    const made = new DataView(new ArrayBuffer(out.length * 2));
    out.forEach((x, i) => made.setInt16(i * 2, x, true));
    return new Uint8Array(made.buffer);
  }
}
/** Of the line between the samples: for a width of one this is the value in between, and for more the mean of them. */
function mean(all: readonly number[], at: number, width: number): number {
  const first = Math.floor(at);
  if (width <= 1) {
    const part = at - first;
    return (all[first] ?? 0) * (1 - part) + (all[first + 1] ?? 0) * part;
  }
  let sum = 0;
  for (let i = first; i < at + width; i += 1) {
    const share = Math.min(i + 1, at + width) - Math.max(i, at);
    sum += (all[i] ?? 0) * Math.max(0, share);
  }
  return sum / width;
}

/** Two sounds as one. The shorter one is followed by silence. */
export function mixed(a: Uint8Array, b: Uint8Array): Uint8Array {
  const [x, y] = [samples(a), samples(b)];
  const made = new DataView(new ArrayBuffer(Math.max(x.byteLength, y.byteLength)));
  for (let i = 0; i < made.byteLength; i += 2) {
    const one = i < x.byteLength ? x.getInt16(i, true) : 0;
    const other = i < y.byteLength ? y.getInt16(i, true) : 0;
    made.setInt16(i, clip(one + other), true);
  }
  return new Uint8Array(made.buffer);
}

/** How loud it is, from 0 to 1. */
export function loudness(pcm: Uint8Array): number {
  const view = samples(pcm);
  if (view.byteLength === 0) return 0;
  let sum = 0;
  for (let i = 0; i < view.byteLength; i += 2) sum += view.getInt16(i, true) ** 2;
  return Math.sqrt(sum / (view.byteLength / 2)) / 32_768;
}

/* G.711 with the mu-law, the sound of the telephone network itself: one byte for each of 8,000 samples a second. */

const BIAS = 0x84;
const CLIP = 32_635;

export function toMuLaw(pcm: Uint8Array): Uint8Array {
  const view = samples(pcm);
  const out = new Uint8Array(view.byteLength / 2);
  for (let i = 0; i < out.length; i += 1) {
    const x = view.getInt16(i * 2, true);
    const size = Math.min(Math.abs(x), CLIP) + BIAS;
    const exponent = Math.floor(Math.log2(size)) - 7;
    const mantissa = (size >> (exponent + 3)) & 0x0f;
    out[i] = ~((x < 0 ? 0x80 : 0) | (exponent << 4) | mantissa) & 0xff;
  }
  return out;
}
export function fromMuLaw(bytes: Uint8Array): Uint8Array {
  const made = new DataView(new ArrayBuffer(bytes.length * 2));
  bytes.forEach((b, i) => {
    const x = ~b & 0xff;
    const size = (((x & 0x0f) << 3) + BIAS) << ((x >> 4) & 0x07);
    made.setInt16(i * 2, (x & 0x80) === 0 ? size - BIAS : BIAS - size, true);
  });
  return new Uint8Array(made.buffer);
}
