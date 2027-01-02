import { format, parse } from '../decimal.ts';
import type { Value } from '../grid.ts';
import type { LeftOut, Why } from '../types.ts';

/** How many of a long list an answer names at once. */
export const FIRST = 20;

/** Two values are one when they have one key. */
export function keyOf(v: Value): string {
  if (v.kind === 'number') {
    if (/^[1-9]\d{0,14}$/.test(v.text)) return `n:${v.text}`;
    const n = parse(v.text);
    return `n:${n === null ? v.text : format(n)}`;
  }
  return v.kind === 'empty' ? '' : `${v.kind[0]}:${v.text}`;
}

/** Cells that could not be used, each once, in the order in which they were met. */
export class Skipped {
  readonly #seen = new Map<string, Why>();
  add(ref: string, why: Why): void {
    if (!this.#seen.has(ref)) this.#seen.set(ref, why);
  }
  get count(): number {
    return this.#seen.size;
  }
  part(from: number): LeftOut[] {
    return [...this.#seen].slice(from, from + FIRST).map(([ref, why]) => ({ ref, why }));
  }
}
