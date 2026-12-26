import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';

/** The line about one row that a sentence of the owner has become, with its Undo. */
export const ENTRY = 'tracker_entry';
/** The mark that code gives an entry of a log. It says nothing of what happened. */
export const MARK = 'ref';

/** The same entry out of the same message has the same mark, so that nothing is written twice. */
export const markOf = (
  kind: 'said' | 'hand' | 'run' | 'photo',
  of: string,
  parts: readonly (Json | undefined)[],
): string => `${kind}-${sha256Hex(JSON.stringify([of, ...parts].map((x) => x ?? null))).slice(0, 16)}`;
