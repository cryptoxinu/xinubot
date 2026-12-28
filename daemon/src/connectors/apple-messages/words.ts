// What the owner reads of this connection.

export const SHEET =
  'Xinu Host reads the texts of Messages on the Mac on which Xinu Bot lives, for the account that is signed in there. Nothing is copied: a bot searches and reads what a task needs, and that goes to this space’s model providers. Photos, voice notes and files are named and never opened, and no text is marked as read. Each text that a bot writes waits for your signature.';
export const CAN = { reads: ['your texts in Messages'], asks: ['sends a text'] };
export const PROOF = 'Your texts can be searched.';
export const NO_TEXTS = 'Messages on this Mac has no chat yet. New texts will be found.';
export const LINE = 'On the Mac of Xinu Bot';
export const REMOVE_BY =
  'in Xinu Host on that Mac open Permissions and turn off “Full Disk Access” and “Send texts from this Mac”, then take Full Disk Access away in System Settings, Privacy & Security.';

export const STORE_CHANGED =
  'Messages on the Mac began a new list of texts, so a text may have come that started nothing. Look into Messages for what you were waiting for.';
