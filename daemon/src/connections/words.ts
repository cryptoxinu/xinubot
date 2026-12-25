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
export const leftAtService = (name: string): string =>
  `An unfinished sign-in may still be listed at ${name}. Ending it there can end this connection too.`;
/** The way there as a sentence of its own. */
export const whereToEnd = (removeBy: string): string => removeBy.charAt(0).toUpperCase() + removeBy.slice(1);
export const movedIssuer = (name: string): string =>
  `${name} changed where it signs people in. Xinu Bot stopped until you have looked.`;
