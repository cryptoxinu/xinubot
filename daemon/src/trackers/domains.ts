import { getDomain } from 'tldts';

/** The tracker of the journeys. */
export const TRIPS = 'trips';

// Whose name a mail comes under: `mail.airline.example` and `airline.example` are of one owner, `a.co.uk` and `b.co.uk` of
// two. Which names stand above that of an owner says the public suffix list, as it is in the pinned package.

/** Anybody can have an address there, so the name says nothing of who writes. */
const FOR_ANYBODY: ReadonlySet<string> = new Set([
  ...['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com'],
  ...['me.com', 'mac.com', 'aol.com', 'mail.com', 'proton.me', 'protonmail.com', 'pm.me', 'zoho.com'],
  ...['fastmail.com', 'fastmail.fm', 'hey.com', 'mailbox.org', 'posteo.de', 'tutanota.com', 'web.de'],
  ...['t-online.de', 'freenet.de', 'libero.it', 'orange.fr', 'free.fr', 'qq.com', '163.com', '126.com'],
  ...['yandex.com', 'yandex.ru', 'mail.ru', 'naver.com'],
]);
/** These have one for each country. */
const IN_MANY_COUNTRIES = /^(?:gmx|yahoo|hotmail|outlook|live)\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/;

/**
 * The name that somebody has registered, or null for a suffix alone, a number and anything that is no name. Suffixes that a
 * company gives out below its own name count too: two customers of one host are two.
 */
export const registrable = (host: string): string | null =>
  getDomain(host.trim().replace(/\.$/, ''), { allowPrivateDomains: true });

/** Whether anybody gets an address under this registered name. */
export const isShared = (own: string): boolean => FOR_ANYBODY.has(own) || IN_MANY_COUNTRIES.test(own);

/**
 * Whether a mail of this domain may change a booking at once (rule 24): it is of the one that the booking came from, or the
 * owner has put it on their list. A place where anybody gets an address is never one of them.
 */
export function mayChange(
  from: string | undefined,
  first: string | undefined,
  listed: readonly string[],
): boolean {
  const own = from === undefined ? null : registrable(from);
  if (own === null || isShared(own)) return false;
  return [...(first === undefined ? [] : [first]), ...listed].some((x) => registrable(x) === own);
}
