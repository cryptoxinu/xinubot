import type { SignInFailure } from '../browser/types.ts';

/** What the owner reads of a sign-in. One sentence for each end, and never a word of the page. */
const WHY: Readonly<Record<SignInFailure, string>> = {
  denied: 'This sign-in was not released.',
  expired: 'This sign-in ended before anything was typed. Try again.',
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
  cancelled: 'This sign-in was stopped.',
  replaced: 'Another of your devices signs in there now.',
  page_changed: 'The page was loaded anew, so nothing was typed. Try again.',
  account_changed: 'This connection is for another account now, so nothing was typed.',
  new_account:
    'This page may want to make a new account or a new password. Look at it, and sign in there yourself.',
  to_confirm: 'The site asks for no login any more. Look at the page, and tap Done when it is your account.',
  not_kept_yet: 'There is no login for this site in your vault.',
};
export const wordsOf = (why: SignInFailure): string => WHY[why];
/** For `unconfirmed` after the last code that one sign-in takes. */
export const CODES_SPENT =
  'Three codes were typed, and the site did not say that you are signed in. Look at the page, or sign in again for a new code.';
export const SIGNED_IN = 'You are signed in.';
