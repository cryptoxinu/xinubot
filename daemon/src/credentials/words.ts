import type { SignInNext } from '@xinu/proto';
import type { SignInFailure } from '../browser/types.ts';
import { insideQuotes } from '../policy/outside-name.ts';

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

/** What the sheet offers after each of them. The card stays open for all but `anew` and `leave`. */
const NEXT: Readonly<Record<SignInFailure, SignInNext>> = {
  ...{ needs_code: 'code', to_confirm: 'done' },
  ...{ denied: 'again', expired: 'again', rejected: 'again', host_locked: 'again', cancelled: 'again' },
  ...{ page_changed: 'again', not_kept_yet: 'again' },
  ...{ needs_owner: 'page', wrong_page: 'page', unsafe_page: 'page', no_form: 'page', new_account: 'page' },
  ...{ unconfirmed: 'page', flow_changed: 'page' },
  ...{ challenge_lost: 'anew', account_changed: 'anew', replaced: 'leave' },
};
export const nextOf = (why: SignInFailure): SignInNext => NEXT[why];
/** For `unconfirmed` at the limit of code attempts. */
export const CODES_SPENT =
  'You reached the code attempt limit. Check the page to see if you’re signed in, or sign in again.';
/** On a card of its own: the owner said "Done" on the page, and nobody waits there for an answer. */
export const notKept = (site: string): string =>
  `You are signed in at ${insideQuotes(site)}, but your login could not be kept. Sign in there once more to keep it.`;
export const SIGNED_IN = 'You are signed in.';
