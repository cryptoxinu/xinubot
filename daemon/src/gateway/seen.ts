import { XinuError } from '../errors.ts';

type Shown = string | number | undefined;

/**
 * Every act of the owner carries what they saw. When it is another one by now, nothing is done: the answer has the one that
 * is there, and the owner decides anew. An app that says nothing of what it showed is served as it was before. Only
 * numbers and short names stand in the answer, so a purge finds none of the owner's words in it.
 */
export function requireSeen<T extends Readonly<Record<string, Shown>>>(
  seen: { readonly [K in keyof T]?: Shown } | undefined,
  now: T,
): void {
  if (seen === undefined || Object.keys(now).every((k) => seen[k] === now[k])) return;
  throw changedSince(now);
}
export function changedSince(now: Readonly<Record<string, Shown>>): XinuError {
  const known = Object.entries(now).filter((e): e is [string, string | number] => e[1] !== undefined);
  return new XinuError('conflict', 'it was changed since', {
    reason: 'changed',
    ...Object.fromEntries(known),
  });
}
