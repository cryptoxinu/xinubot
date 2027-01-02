/**
 * The one switch of the lock of the owner's apps (R-703, R-704). While it is off nothing asks for a session, no message
 * is marked, nothing is held, and every order is judged as before. On since 2027-01-01 by the owner's decision, before
 * its trial.
 */
export const LOCK: { open: boolean } = { open: true };
