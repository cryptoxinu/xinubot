import type { SetupGuide } from '../../connections/types.ts';
import { OPEN_ON_MAC, SIGN } from './words.ts';

export const NOTES_GUIDE = 'apple_notes';
/** Where the steps stand, counted from 0. */
export const MAC_STEP = 0;
export const SIGN_STEP = 1;

/** The signature is a `check` and no `sign`, as the key that is signed names the account, which a guide does not know. */
export const notesGuide: SetupGuide = {
  ...{ id: NOTES_GUIDE, name: 'Notes on your Mac' },
  ...{ ownedBy: 'personal_account', serves: 'one_account', minutes: 1, place: 'Your Mac' },
  steps: [
    { kind: 'check', run: 'own', say: OPEN_ON_MAC },
    { kind: 'check', run: 'own', say: SIGN },
  ],
};
