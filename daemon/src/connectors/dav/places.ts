import { ConnectionError } from '../../connections/oauth.ts';
import type { Credentials } from '../../connections/types.ts';
import { domainOf, parseHandle } from '../shared/handles.ts';

/** The two protocols: calendars and address books. */
export type Kind = 'caldav' | 'carddav';

/** Where both lie, for services whose address says it. All of them want a password for one program. */
const SERVERS: Readonly<Record<string, Readonly<Record<Kind, string>>>> = (() => {
  const of = (caldav: string, carddav: string): Record<Kind, string> => ({ caldav, carddav });
  const icloud = of('caldav.icloud.com', 'contacts.icloud.com');
  const fastmail = of('caldav.fastmail.com', 'carddav.fastmail.com');
  const gmx = of('caldav.gmx.net', 'carddav.gmx.net');
  const mailbox = of('dav.mailbox.org', 'dav.mailbox.org');
  return {
    ...{ 'icloud.com': icloud, 'me.com': icloud, 'mac.com': icloud },
    ...{ 'fastmail.com': fastmail, 'fastmail.fm': fastmail },
    ...{ 'gmx.net': gmx, 'gmx.de': gmx, 'gmx.at': gmx, 'gmx.ch': gmx },
    'web.de': of('caldav.web.de', 'carddav.web.de'),
    'yahoo.com': of('caldav.calendar.yahoo.com', 'carddav.address.yahoo.com'),
    'mailbox.org': mailbox,
  };
})();
/** These let nobody in with a password; they are connected by their own sign-in. */
const OTHERS: ReadonlySet<string> = new Set([
  ...['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
]);

/** Those whose servers lie at several addresses of their own. Of nobody else is it known which names are theirs. */
const FAMILIES = ['icloud.com', 'fastmail.com', 'gmx.net', 'web.de', 'yahoo.com', 'mailbox.org'];
/** Whether the password for one address may go to the other: the same host and port, or another server of a known service. */
export function isSamePlace(theirs: URL, other: URL): boolean {
  if (theirs.host === other.host) return true;
  const isOf = (u: URL, family: string): boolean => u.port === '' && u.hostname.endsWith(`.${family}`);
  return FAMILIES.some((x) => isOf(theirs, x) && isOf(other, x));
}

/** What the owner has entered, in the form in which it is used. */
export interface Entered {
  user: string;
  password: string;
  /** Where the look for the server begins. */
  start: URL;
  /** The start is a guess from the address alone, and neither known nor entered. */
  isGuess: boolean;
}
const HOST = /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/;

/** The address of a server as somebody types it: `dav.example.org`, or a whole address with a path. */
function serverIn(given: string, kind: Kind): URL | null {
  const known = SERVERS[given.toLowerCase().replace(/\.$/, '')];
  if (known !== undefined) return new URL(`https://${known[kind]}/`);
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `https://${given}`);
  if (url === null || url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  [url.search, url.hash] = ['', ''];
  return HOST.test(url.hostname) ? url : null;
}
export function enteredIn(c: Pick<Credentials, 'entry'>, kind: Kind): Entered {
  const typed = (c.entry('address') ?? '').trim();
  const password = (c.entry('password') ?? '').trim();
  const address = parseHandle('email', typed)?.value;
  const given = (c.entry('server') ?? '').trim();
  // A colon ends the name in what is sent to the server, so no name has one.
  const user = address ?? typed;
  if (user === '' || password === '' || /[:\p{Cc}]/u.test(user)) throw new ConnectionError('key_missing');
  if (given !== '') {
    const start = serverIn(given, kind);
    // What was typed stays, and the owner mends it.
    if (start === null) throw new ConnectionError('key_missing');
    return { user, password, start, isGuess: false };
  }
  if (address === undefined) throw new ConnectionError('key_missing');
  const domain = domainOf(address);
  if (OTHERS.has(domain)) throw new ConnectionError('not_supported');
  const known = SERVERS[domain]?.[kind];
  return {
    ...{ user, password, start: new URL(`https://${known ?? domain}/`), isGuess: known === undefined },
  };
}
