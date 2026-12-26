import type { Token } from '../text.ts';

/** As long as what the small model reads at once: with its question it stays well below what the program can hold. */
const PIECE = 1_500;
/** Of a longer text this many pieces are read. What stands behind them has been read by code. */
export const MOST_PIECES = 24;

export interface Piece {
  start: number;
  end: number;
}

/** A long text in parts that end where a line, a sentence or at least a word does. */
export function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  for (let start = 0; start < text.length;) {
    const end = endOf(text, start);
    if (text.slice(start, end).trim() !== '') out.push({ start, end });
    start = end;
  }
  return out;
}
function endOf(text: string, from: number): number {
  if (text.length - from <= PIECE) return text.length;
  const part = text.slice(from, from + PIECE);
  for (const ends of [/^[\s\S]*\n/, /^[\s\S]*[.!?;]\s/, /^[\s\S]*\s/]) {
    const n = ends.exec(part)?.[0].length ?? 0;
    if (n > PIECE / 4) return from + n;
  }
  return from + PIECE;
}

/** The place of a token in the text that its piece was cut from. */
export const moved = <T extends Pick<Token, 'start' | 'end'>>(x: T, by: number): T => ({
  ...x,
  start: x.start + by,
  end: x.end + by,
});
