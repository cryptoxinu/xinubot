/**
 * Whether a file can lie sealed in the vault: a scan that the owner keeps, an attachment with a secret in it, a form
 * that a value was written into (L84a, L82, R-728). On since 2027-01-01 by the owner's decision. Still owed: on a real
 * iPhone a made-up passport was kept with its scan, a made-up PDF with a card number was sent in a chat and put back,
 * and a filled form went to a mailbox of a test, and a search of the database and of the files of that day found
 * neither a picture nor a page of them in the clear.
 */
export const VAULT_FILES = { open: true };
