import type { Json, JsonObject } from '@xinu/proto';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';

/* What the vault needs of the forms when it takes a value out of them that it has noticed late (R-545). */

export type TakesOut = (t: Tx, id: string, rewrite: () => void) => void;
const takers = new Registry<'errand', TakesOut>('withdrawal from forms');
export const registerTakesOut = (fn: TakesOut): void => takers.add('errand', fn);

/** Changes the rows of a form by `rewrite`, and nothing that was signed for it allows anything afterwards. */
export function takeOut(t: Tx, id: string, rewrite: () => void): void {
  const fn = takers.get('errand');
  if (fn === undefined) rewrite();
  else fn(t, id, rewrite);
}

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** A record without the digest of each line that says something else now, since that could be tried against guesses. */
export function withoutDigests(before: Json | undefined, after: Json): Json {
  if (!isObject(before) || !isObject(after)) return after;
  const [old, lines] = [before['lines'], after['lines']];
  if (!Array.isArray(old) || !Array.isArray(lines)) return after;
  const next = lines.map((l, i) =>
    isObject(l) && JSON.stringify(l) !== JSON.stringify(old[i]) ? { ...l, digest: '' } : l,
  );
  return { ...after, lines: next };
}
