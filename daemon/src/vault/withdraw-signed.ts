import { putNotice } from '../engine/health.ts';
import type { Tx } from '../store/index.ts';

/*
 * What the owner signed stays word for word when a value is taken out of a space (R-545): the signature counts for these
 * words alone, and a permission without its words would allow nothing or something else. So the owner is told where the
 * value still stands.
 */

const SIGNED = {
  permission: ['a permission', 'permissions'],
  sheet: ['a sheet of what a bot may do by itself', 'sheets of what a bot may do by itself'],
  rule: ['a rule', 'rules'],
  folder: ['a folder that you opened', 'folders that you opened'],
} as const;
export type SignedKind = keyof typeof SIGNED;

const CODE = 'vault_value_signed';
/** One line for all of them, in the conversation in which the value was given. */
export function tellSigned(t: Tx, threadId: string, found: readonly SignedKind[]): void {
  const kinds = [...new Set(found)].map((kind) => {
    const [one, many] = SIGNED[kind];
    return found.filter((x) => x === kind).length === 1 ? one : many;
  });
  if (kinds.length === 0) return;
  const where = kinds.length === 1 ? kinds[0] : `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}`;
  const text = `Something that is in your vault now also stands in what you signed: ${where}. It stays there word for word, as your signature counts for those words alone. Take it back in the settings, and allow it again without that value.`;
  putNotice(t, { code: CODE, text, threadId });
}
