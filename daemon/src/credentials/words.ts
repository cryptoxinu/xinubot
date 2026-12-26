import type { SignInFailure } from '../browser/types.ts';

/** What the owner reads of a sign-in. One sentence for each end, and never a word of the page. */
const WHY: Readonly<Record<SignInFailure, string>> = {
  denied: 'This sign-in was not released.',
  expired: 'That took longer than two minutes, so nothing was typed. Try again.',
  needs_owner: 'Sign in on the page yourself.',
  challenge_lost: 'The page is gone. Ask your bot to sign in again.',
  wrong_page: 'The page is not on this site’s own address, so nothing was typed. Sign in there yourself.',
  unsafe_page: 'The page would not keep the password to itself, so it was not typed. Sign in there yourself.',
  no_form: 'There is no field for a password on this page. Open the page to sign in at first.',
  rejected: 'The site says that the name or the password is wrong.',
  unconfirmed: 'The site did not say whether you are signed in. Look at the page.',
  flow_changed: 'The site signs in differently than the last time. Sign in once yourself.',
  needs_code: 'The site wants a code. Type it here.',
  host_locked: 'Your Mac is locked. Unlock it and try again.',
  not_kept_yet: 'There is no login for this site in your vault.',
};
export const wordsOf = (why: SignInFailure): string => WHY[why];
export const SIGNED_IN = 'You are signed in.';
