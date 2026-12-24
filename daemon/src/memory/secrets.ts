import type { Kind } from '../vault/kinds.ts';
import { isSecretField } from '../vault/kinds.ts';
import { recognise } from '../vault/recognise.ts';

/** What opens something. The number of a passport or an account is a sensitive fact and no key. */
const OPENS: ReadonlySet<Kind> = new Set<Kind>(['login', 'wifi', 'code', 'key', 'recovery', 'card']);
export const MASK = '•';

/** The places of passwords, codes and keys in a text, as the vault knows them. */
const secretsIn = (text: string): { start: number; end: number }[] =>
  recognise(text).filter((f) => OPENS.has(f.kind) && isSecretField(f.kind, f.field));
export const holdsSecret = (text: string): boolean => text.includes(MASK) || secretsIn(text).length > 0;
/** The same text with a dot for each character of a secret, so that every place in it stays. */
export const masked = (text: string): string =>
  secretsIn(text).reduce(
    (s, { start, end }) => s.slice(0, start) + s.slice(start, end).replace(/\S/g, MASK) + s.slice(end),
    text,
  );
