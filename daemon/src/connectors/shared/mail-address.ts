import { domainToASCII } from 'node:url';

const MOST_LOCAL = 64;
const MOST_DOMAIN = 253;
const BLANK = /[\s\p{Cc}\p{Cf}\p{Zs}]/u;
/** What an address of the web has beside the name of its host. Reading one as a host would leave out what follows, or undo it. */
const NO_HOST = /[/\\?#%:]/;

/**
 * The one form of a mail address (rule 7), or null when it is none: in small letters, with the plain name of its domain. It
 * stands by itself, so that whatever compares two addresses can ask it.
 */
export function mailAddress(raw: string): string | null {
  const given = raw.trim().normalize('NFC');
  const at = given.lastIndexOf('@');
  const [local, domain] = [given.slice(0, at), given.slice(at + 1)];
  if (at < 1 || local.length > MOST_LOCAL || domain === '') return null;
  // A blank or a bracket belongs to a list or to a name, and whoever reads one of these by itself has cut it wrongly.
  if (/[<>,;:\\"()[\]]/.test(local) || local.includes('@') || BLANK.test(given)) return null;
  if (NO_HOST.test(domain)) return null;
  // Empty for what is no name of a host.
  const ascii = domainToASCII(domain).toLowerCase();
  if (ascii === '' || ascii.length > MOST_DOMAIN || !/^[a-z0-9.-]+$/.test(ascii)) return null;
  // Between two dots of a name there is always something.
  if (!ascii.includes('.') || ascii.split('.').includes('')) return null;
  return `${local}@${ascii}`.toLowerCase();
}
/** The readers of a mail in that form, each once. What is no address stays, and is refused as that. */
export const readersIn = (all: readonly string[]): string[] => [
  ...new Set(all.map((h) => mailAddress(h) ?? h)),
];
