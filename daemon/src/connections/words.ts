import { descriptorNamed, descriptorNow, suiteOf } from './registry.ts';
import { type Account, type ConnectionDescriptor, type ConnectionReason, mayPass } from './types.ts';
import { stateOf } from './rows.ts';

// The few sentences that the daemon itself writes. The apps have those of the page and of the sign-in card.

/** The row itself knows best what it is: a server that the owner added by its address is in no list. */
const servedBy = (a: Account): Pick<ConnectionDescriptor, 'name' | 'removeBy'> | undefined =>
  suiteOf(stateOf(a).service) ?? descriptorNow(a) ?? descriptorNamed(stateOf(a).service);
/** What the owner calls the service of this row. */
export const nameOf = (a: Account): string => servedBy(a)?.name ?? a.label;
export const removeByOf = (a: Account): string | undefined => servedBy(a)?.removeBy;
export const serviceName = (service: string): string | undefined =>
  suiteOf(service)?.name ?? descriptorNamed(service)?.name;
/** What the page says under the name of the service: the address of the account, mostly. */
export const lineOf = (a: Account, d: ConnectionDescriptor | null | undefined): string =>
  d?.line?.(a) ?? stateOf(a).shown ?? a.label;
/** The connection in one line of a card: "Google, you@example.com". */
export function calledOf(a: Account): string {
  const [name, line] = [nameOf(a), lineOf(a, descriptorNow(a) ?? descriptorNamed(stateOf(a).service))];
  // Part of it is what the service said, and the card has one line for each thing.
  return (line === name ? name : `${name}, ${line}`).replace(/\s+/g, ' ');
}
/** Only a refusal asks for a sign-in. Without a reason nobody knows whether the old one counts, as after a restore. */
const REFUSED: readonly (ConnectionReason | null)[] = [
  null,
  'expired',
  'revoked',
  'key_missing',
  'key_rejected',
];
/** What is wrong with a connection, for the owner. */
export function troubleOf(name: string, reason: ConnectionReason | null): string {
  if (reason === 'server_unreachable') return `${name} does not answer. Xinu Bot tries again by itself.`;
  if (reason === 'turned_away') return `${name} lets nobody in for now. Xinu Bot tries again by itself.`;
  if (REFUSED.includes(reason)) return `${name} needs you to sign in again. Open Connections.`;
  return `${name} needs a look. Open Connections.`;
}
/** The same for a model whose work waits for this account. */
export const waitsWith = (name: string, reason: ConnectionReason | null): string =>
  mayPass(reason)
    ? `${name} does not answer. Xinu Bot asks it again by itself, and the owner has nothing to sign in to.`
    : reason === 'host_permission'
      ? `${name} cannot be read until the owner allows it on the Mac. The owner has been asked.`
      : `${name} wants the owner to sign in again. The owner has been asked.`;
export const manyNeedYou = (n: number): string =>
  n === 1 ? 'One connection needs you.' : `${n} connections need you.`;
export const forgotten = (name: string, removeBy: string | undefined): string =>
  `Xinu Bot has forgotten ${name}.${removeBy === undefined ? '' : ` To end it at ${name} too: ${removeBy}`}`;
export const leftAtService = (name: string): string =>
  `An unfinished sign-in may still be listed at ${name}. Ending it there can end this connection too.`;
/** Why the service is not asked to end an access: another connection could go with it, or it takes no such request. */
export type WhyItStays = 'others' | 'no_way';
/** Before the owner removes a connection whose access is not ended at the service, in one sentence. */
export const staysAtService = (name: string, why: WhyItStays, removeBy: string | undefined): string => {
  const how = removeBy === undefined ? '' : `; to end it yourself: ${removeBy.replace(/\.$/, '')}`;
  const because =
    why === 'others'
      ? 'ending it could end another connection too'
      : `${name} offers no way to end it from here`;
  return `The access is deleted here, but it still exists at ${name}, because ${because}${how}.`;
};
/** The way there as a sentence of its own. */
export const whereToEnd = (removeBy: string): string => removeBy.charAt(0).toUpperCase() + removeBy.slice(1);
export const movedIssuer = (name: string): string =>
  `${name} changed where it signs people in. Xinu Bot stopped until you have looked.`;
