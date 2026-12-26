/** What code recognises in the owner's own words: the daemon's own rules, so that the sets measure what ships. */
import { type Found, recognise as found, signInCodes } from '../../daemon/src/vault/recognise.ts';

export { suspect } from '../../daemon/src/vault/suspect.ts';
export type Span = Pick<Found, 'start' | 'end' | 'kind' | 'by'>;

/** Everything code takes out of a message that is a secret; the user name beside a password is none. */
export const recognise = (text: string): Span[] =>
  found(text).filter((f) => f.field !== 'user' && f.field !== 'network');

/** What is taken for the code of a sign-in: such a value is dropped, not kept. */
export const onlyAsCode = signInCodes;
