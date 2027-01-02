import type { Unsupported } from '../types.ts';

/** What `Tool.notYet` of the browser and of the signing in both say. */
export const NO_SITES: Unsupported = {
  kind: 'not_built',
  what: 'Xinu Bot cannot use a site as the owner yet.',
  nearest: 'It can open what the site shows to everybody.',
};
export const NEEDS_CHROME: Unsupported = {
  kind: 'needs_you',
  what: 'Google Chrome is not on this Mac.',
  nearest: 'It can read a page that needs no browser.',
};
