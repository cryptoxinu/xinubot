// What the owner reads of this connection.

export const SHEET =
  'Notes are read on your Mac, by the Xinu Bot app there, while it is open. Nothing is copied: a bot searches and reads what a task needs, and that goes to this space\'s model providers. "Recently Deleted" is never read, and of a locked note only its title. Xinu Bot changes nothing in Notes. To save something there it hands you the text.';
export const OPEN_ON_MAC =
  'Open Xinu Bot on the Mac with your notes. macOS asks there once whether it may use Notes: choose Allow.';
export const SIGN = 'Look through what your bots may read, and allow it.';
export const SIGN_FIRST = 'Allow this first. Nothing is read before that.';
export const NO_MAC =
  'Xinu Bot is on no Mac of yours yet. Install it on the Mac where you use Notes, and add that Mac under Devices. If it was just added, say under “Needs you” that it is yours.';
export const NO_ACCOUNT = 'Notes on that Mac has no account yet. Open Notes there once.';
export const PROOF = 'Your notes can be searched there.';
export const REMOVE_BY =
  'on that Mac open System Settings, Privacy & Security, Automation, and turn off Notes under Xinu Bot.';

export const notOpen = (mac: string): string => `Open Xinu Bot on ${mac}, and keep it open.`;
export const macOSAsks = (mac: string): string =>
  `macOS on ${mac} asks whether Xinu Bot may use Notes. Choose Allow there.`;
export const macOSRefused = (mac: string): string =>
  `macOS does not let Xinu Bot into Notes on ${mac}. Open System Settings there, Privacy & Security, Automation, and turn on Notes under Xinu Bot.`;
export const didNotOpen = (mac: string): string => `Notes did not open on ${mac}. Open it there once.`;
export const noAnswer = (mac: string): string => `Notes on ${mac} did not answer. Try again.`;
export const taken = (mac: string): string =>
  `The notes on ${mac} are connected already. Remove that connection first, or open Xinu Bot on another Mac.`;
