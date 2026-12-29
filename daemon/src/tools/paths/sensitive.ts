import { basename } from 'node:path';
import { GUARDED_FILE, GUARDED_PATHS } from '../../policy/hard-blocks.data.ts';

/**
 * The sensitive paths of rule 3. The list itself is `policy/hard-blocks.data.ts`, so that the hard blocks, the file
 * tools and the command sandbox can never disagree. This file only says how a path is held against it.
 */
const RUNS = Object.values(GUARDED_PATHS).flat();
/** The folders of our own apps go on with the rest of a bundle id. */
const goesOn = (run: string): boolean => run.includes('dev.example.xinubot');

/**
 * The Mac's file system ignores case and the Unicode form, so what is refused is compared without both. By way of the
 * upper case, because some letters, as the long s, have a plain one only there.
 */
export const folded = (path: string): string => path.normalize('NFC').toUpperCase().toLowerCase();
/** The home folder of somebody, where programs keep their settings and nobody builds anything. */
export const isHome = (path: string): boolean => /^\/users\/[^/]+$/.test(folded(path));

/** Whether a whole path, or a folder above it, is on the list. */
export function isSensitive(path: string): boolean {
  const text = `${folded(path)}/`;
  if (text.split('/').some((part) => GUARDED_FILE.test(part))) return true;
  return RUNS.some((run) => text.includes(`/${run}/`) || (goesOn(run) && text.includes(`/${run}.`)));
}

/** Whether it is of our own apps, which no order opens (R-711). */
export function isOurs(path: string): boolean {
  const text = `${folded(path)}/`;
  return (GUARDED_PATHS['own_app'] ?? []).some(
    (run) => text.includes(`/${run}/`) || (goesOn(run) && text.includes(`/${run}.`)),
  );
}

/** A name that may be written into the workspace: one on the list gets another beginning. */
export const plainName = (name: string): string => (isSensitive(`/${basename(name)}`) ? `_${name}` : name);

/** The same list as regular expressions of the macOS sandbox, which knows no "ignore case". */
export function sensitivePatterns(): string[] {
  const letters = (run: string): string =>
    [...run]
      .map((c) => (/[a-z]/.test(c) ? `[${c}${c.toUpperCase()}]` : /[\w/ ]/.test(c) ? c : `[${c}]`))
      .join('');
  return [
    ...RUNS.map((run) => `/${letters(run)}${goesOn(run) ? '(/|[.]|$)' : '(/|$)'}`),
    // `GUARDED_FILE`, as this dialect writes it.
    `/[.]${letters('env')}([.][^/]*)?(/|$)`,
  ];
}

/** Keys, and what a password program writes. They are never offered, also when the owner opened the folder around them. */
export const SECRET_FILE =
  /\.(?:pem|p12|pfx|ppk|gpg|kdbx?|keychain(?:-db)?|1pux|1pif|agilekeychain|opvault|ovpn|mobileprovision)$|^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/i;
