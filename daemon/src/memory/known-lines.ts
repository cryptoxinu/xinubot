import type { JsonObject } from '@xinu/proto';
import { Registry } from '../registry.ts';
import type { Reader } from './types.ts';

/** A line of another part in "What it knows about you" (CHANGES 318): words that code made, and the call that undoes it. */
export interface KnownLine {
  id: string;
  text: string;
  at: number;
  undo: { route: string; body: JsonObject };
}
export type KnownLines = (r: Reader, of: { space: string; bot: string | null }) => KnownLine[];

const parts = new Registry<string, KnownLines>('known lines');
/** In `wire` only. Memory stores none of them. */
export const registerKnownLines = (name: string, fn: KnownLines): void => parts.add(name, fn);

export const knownLines = (
  r: Reader,
  of: { space: string; bot: string | null },
): (KnownLine & { from: string })[] =>
  parts.keys().flatMap((from) => (parts.get(from)?.(r, of) ?? []).map((l) => ({ ...l, from })));
