import { descriptorNamed, suiteOf } from './registry.ts';
import { type Account } from './types.ts';
import { stateOf } from './rows.ts';

// The few sentences that the daemon itself writes. The apps have those of the page and of the sign-in card.

/** What the owner calls the service of this row. */
export function nameOf(a: Account): string {
  const { service } = stateOf(a);
  return suiteOf(service)?.name ?? descriptorNamed(service)?.name ?? a.label;
}
export const removeByOf = (a: Account): string | undefined => {
  const { service } = stateOf(a);
  return suiteOf(service)?.removeBy ?? descriptorNamed(service)?.removeBy;
};
export const manyNeedYou = (n: number): string =>
  n === 1 ? 'One connection needs you.' : `${n} connections need you.`;
export const forgotten = (name: string, removeBy: string | undefined): string =>
  `Xinu Bot has forgotten ${name}.${removeBy === undefined ? '' : ` To end it at ${name} too: ${removeBy}`}`;
export const leftAtService = (name: string, removeBy: string | undefined): string =>
  `A sign-in that was not finished may still be listed at ${name}, and ending it there may end this connection too${removeBy === undefined ? '.' : `: ${removeBy}`}`;
export const movedIssuer = (name: string): string =>
  `${name} changed where it signs people in. Xinu Bot stopped until you have looked.`;
