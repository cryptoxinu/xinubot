import { crc32, deflateSync } from 'node:zlib';
import { type Course, type PageMark, type Picture, type Rect, coursesOf, lightAt, rectOf } from './marks.ts';

/** Dots to each side that make one dot of the picture, so that thin lines are not lost. */
const FINE = 3;
/** The most dots along one side of a picture. */
const MOST = 900;
/** No line is thinner than this in fine dots. */
const THINNEST = 2;
/** As far as the ends of strokes and letters may stand over what is said of their place, in points. */
const OVER = 20;

export interface Pen {
  /** The dots of a picture, or null where nobody can read them. */
  pictureOf(given: unknown): Promise<Picture | null>;
  /** The outline of a letter for a size of 1. Null: the font does not say. */
  outlineOf(font: string, letter: string): ArrayLike<number> | null;
}

/** A part of a page in grey, a byte for each dot, the first row at the top. */
export interface Dots {
  bytes: Buffer;
  wide: number;
  high: number;
  /** Dots for a point. */
  scale: number;
}
/** Draws a part of a page in grey, as a PNG: lines, letters and pictures as they lie, and nothing that is cut off by a clip. */
export async function drawPart(marks: readonly PageMark[], part: Rect, pen: Pen): Promise<Buffer> {
  const { bytes, wide, high } = await dotsOf(marks, part, pen);
  return png(bytes, wide, high);
}
/** The same as bare dots, for code that holds two pages against each other. */
export async function dotsOf(marks: readonly PageMark[], part: Rect, pen: Pen): Promise<Dots> {
  const [left, bottom, right, top] = part;
  const scale = Math.min(2, MOST / Math.max(right - left, top - bottom));
  const [wide, high] = [Math.ceil((right - left) * scale), Math.ceil((top - bottom) * scale)];
  const fine = new Fine(wide * FINE, high * FINE, left, top, scale * FINE);
  for (const m of marks) {
    const [l, b, r, t] = m.rect;
    if (l > right + OVER || r < left - OVER || b > top + OVER || t < bottom - OVER) continue;
    if (m.is === 'path') {
      if (m.fill !== null) fine.fill(m.courses, m.fill);
      if (m.stroke !== null) fine.stroke(m.courses, m.stroke, m.width);
    } else if (m.is === 'picture') {
      const picture = m.given === null ? null : await pen.pictureOf(m.given);
      if (picture !== null) fine.paint(picture, m.matrix, m.rect);
    } else
      for (const { font, letter, matrix } of m.glyphs) {
        const outline = pen.outlineOf(font, letter);
        if (outline !== null)
          fine.fill(
            coursesOf(outline, matrix).map((c) => ({ ...c, isClosed: true })),
            m.ink,
          );
      }
  }
  return { bytes: fine.shrunk(wide, high), wide, high, scale };
}

/** A sheet with more dots than the picture will have. Its first row is the top one. */
class Fine {
  readonly #dots: Uint8Array;
  readonly #wide: number;
  readonly #high: number;
  readonly #left: number;
  readonly #top: number;
  readonly #scale: number;
  constructor(wide: number, high: number, left: number, top: number, scale: number) {
    this.#dots = new Uint8Array(wide * high).fill(255);
    [this.#wide, this.#high, this.#left, this.#top, this.#scale] = [wide, high, left, top, scale];
  }
  #placed(points: readonly number[]): number[] {
    return points.map((n, i) => (i % 2 === 0 ? n - this.#left : this.#top - n) * this.#scale);
  }
  /** What lies within the lines, going by how often they run around it. */
  fill(courses: readonly Course[], light: number): void {
    const edges: [number, number, number, number, number][] = [];
    for (const course of courses) {
      const p = this.#placed(course.points);
      for (let i = 0; i + 1 < p.length; i += 2) {
        const j = (i + 2) % p.length;
        const [x, y, a, b] = [p[i] ?? 0, p[i + 1] ?? 0, p[j] ?? 0, p[j + 1] ?? 0];
        if (y !== b) edges.push(y < b ? [y, b, x, a, 1] : [b, y, a, x, -1]);
      }
    }
    const from = Math.max(0, Math.floor(Math.min(...edges.map((e) => e[0]), Infinity)));
    const to = Math.min(this.#high - 1, Math.ceil(Math.max(...edges.map((e) => e[1]), -Infinity)));
    for (let row = from; row <= to; row++) {
      const y = row + 0.5;
      const cuts = edges
        .filter(([low, up]) => y >= low && y < up)
        .map(([low, up, x, a, way]) => ({ x: x + ((a - x) * (y - low)) / (up - low), way }))
        .sort((p, q) => p.x - q.x);
      let around = 0;
      for (const [i, { x, way }] of cuts.entries()) {
        around += way;
        const end = cuts[i + 1]?.x;
        if (around !== 0 && end !== undefined) this.#row(row, x, end, light);
      }
    }
  }
  #row(row: number, from: number, to: number, light: number): void {
    const [a, b] = [Math.max(0, Math.round(from)), Math.min(this.#wide, Math.round(to))];
    if (b > a) this.#dots.fill(light, row * this.#wide + a, row * this.#wide + b);
  }
  stroke(courses: readonly Course[], light: number, width: number): void {
    const half = Math.max(THINNEST, width * this.#scale) / 2;
    for (const { points, isClosed } of courses) {
      const p = this.#placed(isClosed ? [...points, points[0] ?? 0, points[1] ?? 0] : points);
      for (let i = 2; i + 1 < p.length; i += 2)
        this.#line([p[i - 2] ?? 0, p[i - 1] ?? 0], [p[i] ?? 0, p[i + 1] ?? 0], half, light);
    }
  }
  #line([x, y]: [number, number], [a, b]: [number, number], half: number, light: number): void {
    const [dx, dy] = [a - x, b - y];
    const far = dx * dx + dy * dy;
    const [l, bottom, r, t] = rectOf([x, y, a, b]);
    for (let row = Math.max(0, Math.floor(bottom - half)); row <= Math.min(this.#high - 1, t + half); row++)
      for (let col = Math.max(0, Math.floor(l - half)); col <= Math.min(this.#wide - 1, r + half); col++) {
        const [px, py] = [col + 0.5 - x, row + 0.5 - y];
        const along = far === 0 ? 0 : Math.min(1, Math.max(0, (px * dx + py * dy) / far));
        if (Math.hypot(px - along * dx, py - along * dy) <= half) this.#dots[row * this.#wide + col] = light;
      }
  }
  paint(picture: Picture, m: Parameters<typeof lightAt>[1], [l, b, r, t]: Rect): void {
    const [from, first, to, last] = [
      ...[(l - this.#left) * this.#scale, (this.#top - t) * this.#scale],
      ...[(r - this.#left) * this.#scale, (this.#top - b) * this.#scale],
    ] as [number, number, number, number];
    for (let row = Math.max(0, Math.floor(first)); row < Math.min(this.#high, last); row++)
      for (let col = Math.max(0, Math.floor(from)); col < Math.min(this.#wide, to); col++) {
        const [x, y] = [this.#left + (col + 0.5) / this.#scale, this.#top - (row + 0.5) / this.#scale];
        const light = lightAt(picture, m, x, y);
        // What is not seen of a picture is told as white, and hides nothing.
        if (light !== null && (light < 250 || picture.kind === 2))
          this.#dots[row * this.#wide + col] = Math.round(light);
      }
  }
  shrunk(wide: number, high: number): Buffer {
    const out = Buffer.alloc(wide * high);
    for (let row = 0; row < high; row++)
      for (let col = 0; col < wide; col++) {
        let sum = 0;
        for (let y = 0; y < FINE; y++)
          for (let x = 0; x < FINE; x++)
            sum += this.#dots[(row * FINE + y) * this.#wide + col * FINE + x] ?? 255;
        out[row * wide + col] = Math.round(sum / FINE ** 2);
      }
    return out;
  }
}

function png(dots: Buffer, wide: number, high: number): Buffer {
  const piece = (name: string, body: Buffer): Buffer => {
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    const named = Buffer.concat([Buffer.from(name, 'latin1'), body]);
    size.writeUInt32BE(body.length);
    sum.writeUInt32BE(crc32(named));
    return Buffer.concat([size, named, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(wide, 0);
  head.writeUInt32BE(high, 4);
  // Eight bits of grey for each dot, and before each row a 0: written as it is.
  head.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.concat(
    Array.from({ length: high }, (_, i) =>
      Buffer.concat([Buffer.from([0]), dots.subarray(i * wide, (i + 1) * wide)]),
    ),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ...[piece('IHDR', head), piece('IDAT', deflateSync(rows)), piece('IEND', Buffer.alloc(0))],
  ]);
}
