// A time and a count of taps, drawn as 2 rows of 16 black or white cells at the top left of a page. Whoever has the
// picture reads when the page changed. The pages and the web viewer hold the same few lines (`PAGE_MARK`, `READ_MARK`).

export const CELL = 16;
export const BITS = 32;
export interface Mark {
  /** The low 24 bits of the clock in milliseconds. */
  t: number;
  /** Taps the page has felt, modulo 16. */
  taps: number;
}
const sum = (t: number, taps: number): number => {
  let s = taps + 5;
  for (let v = t; v > 0; v >>>= 4) s += v & 15;
  return s & 15;
};
/** 24 bits of time, 4 of taps, 4 of a check; the first cell is the highest bit. */
export function bitsOf({ t, taps }: Mark): number[] {
  const low = t & 0xffffff;
  const all = [
    ...Array.from({ length: 24 }, (_, i) => (low >>> (23 - i)) & 1),
    ...Array.from({ length: 4 }, (_, i) => ((taps & 15) >>> (3 - i)) & 1),
    ...Array.from({ length: 4 }, (_, i) => (sum(low, taps & 15) >>> (3 - i)) & 1),
  ];
  return all;
}
/** `at` gives the brightness, 0 to 255, at a place in the picture; `scale` is picture pixels for one of the page. */
export function readMark(at: (x: number, y: number) => number, scale: number): Mark | null {
  let t = 0;
  let rest = 0;
  for (let i = 0; i < BITS; i++) {
    const x = ((i % 16) + 0.5) * CELL * scale;
    const y = (Math.floor(i / 16) + 0.5) * CELL * scale;
    const bit = at(Math.floor(x), Math.floor(y)) > 127 ? 1 : 0;
    if (i < 24) t = (t << 1) | bit;
    else rest = (rest << 1) | bit;
  }
  const taps = rest >>> 4;
  return (rest & 15) === sum(t, taps) ? { t, taps } : null;
}
/** Milliseconds from the mark to `now`, both on one clock. */
export const since = (t: number, now: number): number => ((now & 0xffffff) - t) & 0xffffff;

/** For a page: `mark()` writes the time of a change into the cells before the next picture. */
export const PAGE_MARK = `
const cv = document.createElement('canvas'); cv.width = ${16 * CELL}; cv.height = ${2 * CELL};
cv.style.cssText = 'position:fixed;left:0;top:0;z-index:9';
document.body.append(cv);
const cx = cv.getContext('2d'); let taps = 0;
function mark() {
  const t = Date.now() % 0x1000000; let s = taps + 5; for (let v = t; v > 0; v >>>= 4) s += v & 15;
  const bits = t.toString(2).padStart(24, '0') + (taps & 15).toString(2).padStart(4, '0') + (s & 15).toString(2).padStart(4, '0');
  for (let i = 0; i < 32; i++) { cx.fillStyle = bits[i] === '1' ? '#fff' : '#000'; cx.fillRect((i % 16) * ${CELL}, (i >> 4) * ${CELL}, ${CELL}, ${CELL}); }
}
addEventListener('pointerdown', () => { taps = (taps + 1) & 15; mark(); });
mark();`;

/** For the web viewer: \`readMark(context, scale)\`, as above. */
export const READ_MARK = `
function readMark(c, scale) {
  const w = Math.ceil(${16 * CELL} * scale), h = Math.ceil(${2 * CELL} * scale);
  const d = c.getImageData(0, 0, w, h).data; let t = 0, rest = 0;
  for (let i = 0; i < 32; i++) {
    const x = Math.floor(((i % 16) + .5) * ${CELL} * scale), y = Math.floor(((i >> 4) + .5) * ${CELL} * scale);
    const o = (y * w + x) * 4, bit = (d[o] + d[o + 1] + d[o + 2]) / 3 > 127 ? 1 : 0;
    if (i < 24) t = (t << 1) | bit; else rest = (rest << 1) | bit;
  }
  const taps = rest >>> 4; let s = taps + 5; for (let v = t; v > 0; v >>>= 4) s += v & 15;
  return (s & 15) === (rest & 15) ? { t, taps } : null;
}`;
