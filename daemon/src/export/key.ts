import { CHECK_LABEL, EXPORT_INFO, ageIdentityOf, readKeyOf, writeKey } from '../backup/recovery-key.ts';

/**
 * The key of one export. The device of the owner makes it and shows it once, and sends the public half alone, so that
 * nobody here can open what was made here. The same code stands in Swift, and `proto/vectors/export-v1.json` keeps the two
 * alike.
 */
const OWN_CHECK = 'xinu-export/check/v1';
const OWN_INFO = 'xinu-export/age/v1';

export const writeExportKey = (key: Uint8Array): string => writeKey(key, OWN_CHECK);
export const exportIdentity = (key: Uint8Array): string => ageIdentityOf(key, OWN_INFO);

export interface OpeningKey {
  kind: 'export' | 'recovery';
  /** In the form of the program `age`, which opens the file with it too. */
  identity: string;
}
/** Either of the two keys that open an export, as somebody types it (R-532). */
export function readOpeningKey(typed: string): OpeningKey {
  const { key, label } = readKeyOf(typed, [OWN_CHECK, CHECK_LABEL]);
  return label === OWN_CHECK
    ? { kind: 'export', identity: exportIdentity(key) }
    : { kind: 'recovery', identity: ageIdentityOf(key, EXPORT_INFO) };
}
