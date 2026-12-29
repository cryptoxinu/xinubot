import type { VaultPlace } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';

/** Two names can look the same, so an address is compared as it is, and whatever else is kept for it there. */
const spotOf = (p: VaultPlace): string =>
  p.kind === 'site' || p.kind === 'service' ? p.origin : canonicalJson({ ...p });

/** What the owner keeps the item for, when this place is none of it. */
export const elsewhere = (places: readonly VaultPlace[], place: VaultPlace): VaultPlace[] =>
  places.some((p) => spotOf(p) === spotOf(place)) ? [] : [...places];

/** What the vault tool does there. A model that reads is told apart from every other place, by Xinu Host as well. */
export const operationAt = (p: VaultPlace): 'read' | 'use' => (p.kind === 'reader' ? 'read' : 'use');

/** A place in the words of a card. */
export function placeWords(p: VaultPlace): string {
  switch (p.kind) {
    case 'site':
    case 'service':
      return URL.parse(p.origin)?.host ?? p.origin;
    case 'person':
      return p.handle;
    case 'command':
      return [p.prefix.join(' '), ...(p.cwd === undefined ? [] : [`in ${p.cwd}`])].join(' ');
    case 'document':
    case 'reader':
      return p.name;
  }
}
