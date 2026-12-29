/**
 * The one switch of the lock of the owner's apps (R-703, R-704). While it is off nothing asks for a session, no message is
 * marked, nothing is held, and every order is judged as before. It goes on in the release after its trial.
 */
export const LOCK: { open: boolean } = { open: false };
