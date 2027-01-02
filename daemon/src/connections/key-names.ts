import type { SecretLabel } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { allRows, isRoot } from './rows.ts';
import type { Account } from './types.ts';
import { calledOf } from './words.ts';

/** The name in the Keychain, as whoever reads the key makes it. All fields of a sign-in at a site have one label. */
function kept({ id, kind, config }: Account): string {
  if (kind !== 'provider') return `${kind === 'site' ? 'site' : 'connector'}.${id}`;
  const { keyName, slug } = (config['provider'] ?? {}) as { keyName?: string; slug?: string };
  return keyName ?? `provider.${slug}.${id}`;
}

/** What the owner calls the sign-ins and connections that the stored keys belong to, never a value (`secret_labels`). */
export function keyNames(r: Reader): SecretLabel[] {
  const all = new Map<string, string[]>();
  for (const a of allRows(r)) {
    if (a.state === 'removing' || !isRoot(a)) continue;
    const label = a.kind === 'provider' || a.kind === 'site' ? a.label : calledOf(a);
    all.set(kept(a), [...(all.get(kept(a)) ?? []), label]);
  }
  // Two sign-ins can have one key.
  return [...all].map(([name, labels]) => ({ name, label: labels.join(' and ') }));
}
