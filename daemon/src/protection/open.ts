/**
 * The one switch of what stands against imitators and harmful files (R-701, R-702). While it is off nothing is marked,
 * told, refused or blocked by it, and everything is as before. One thing holds either way: a mailbox of IMAP says that
 * the check of a sender failed where the mail itself says so, as those of Google and Microsoft do. On since 2027-01-01
 * by the owner's decision. Still owed: its false alarms are measured.
 */
export const PROTECTION: { open: boolean } = { open: true };

/** The connector lists this port only in a build that includes its provider. */
export const protectionPorts = (): 'protection'[] => (PROTECTION.open ? ['protection'] : []);
