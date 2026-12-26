import { type Found, isSecretField } from '../../src/vault/kinds.ts';
import { contextOf, recognise } from '../../src/vault/recognise.ts';

/** The finds of a message that is read with the one before it. */
export function readAfter(text: string, before: string | undefined): Found[] {
  if (before === undefined) return recognise(text);
  const gave = recognise(before).filter((f) => isSecretField(f.kind, f.field));
  return recognise(text, contextOf(before, gave));
}
export const secretsAfter = (text: string, before?: string): Found[] =>
  readAfter(text, before).filter((f) => isSecretField(f.kind, f.field));
