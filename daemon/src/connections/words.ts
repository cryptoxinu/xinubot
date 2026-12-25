import { descriptorNamed, descriptorNow, suiteOf } from './registry.ts';
import type { Account, ConnectionDescriptor } from './types.ts';
import { stateOf } from './rows.ts';

// The few sentences that the daemon itself writes. The apps have those of the page and of the sign-in card.

/** The row itself knows best what it is: a server that the owner added by its address is in no list. */
const servedBy = (a: Account): Pick<ConnectionDescriptor, 'name' | 'removeBy'> | undefined =>
  suiteOf(stateOf(a).service) ?? descriptorNow(a) ?? descriptorNamed(stateOf(a).service);
/** What the owner calls the service of this row. */
export const nameOf = (a: Account): string => servedBy(a)?.name ?? a.label;
export const removeByOf = (a: Account): string | undefined => servedBy(a)?.removeBy;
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
