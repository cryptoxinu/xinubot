import { ConnectionError } from '../../connections/oauth.ts';
import type { ConnectionDescriptor, Credentials, Entry, Identity } from '../../connections/types.ts';
import { type DescriptorParts as CalendarParts, commonOf as calendarOf } from '../calendar/descriptors.ts';
import { type DescriptorParts as ContactsParts, commonOf as contactsOf } from '../contacts/descriptors.ts';
import { healthOf } from '../shared/suite-part.ts';
import type { DavCalendar } from './calendar.ts';
import type { DavContacts } from './contacts.ts';
import { type Kind, enteredIn } from './places.ts';

/** What the owner enters. The same password for one program is good for the calendars, the address book and the mail. */
const entriesFor = (server: string): Entry[] => [
  { name: 'address', label: 'Mail address', secret: false },
  { name: 'password', label: 'App password', secret: true },
  { name: 'server', label: `${server}, only if it is asked for`, secret: false, optional: true },
];
const NOTE =
  'Make a password for Xinu Bot alone at your provider. For iCloud: "Sign-In and Security", then "App-Specific Passwords". One that you have made for your mail here works too.';

function plainPart(
  kind: Kind,
  server: string,
): Pick<
  ConnectionDescriptor,
  'signIn' | 'keyPage' | 'entries' | 'note' | 'removeBy' | 'config' | 'identity'
> {
  return {
    ...{ signIn: 'key', keyPage: 'https://account.apple.com/account/manage', entries: entriesFor(server) },
    ...{ note: NOTE, removeBy: 'delete the app password in the settings of your provider.' },
    config: () => ({ backend: 'dav' }),
    identity(_a, c: Credentials): Promise<Identity> {
      const { user, start } = enteredIn(c, kind);
      return Promise.resolve({ service: kind, tenant: start.host, principal: user, shown: user });
    },
  };
}
/** Where nobody has said which server it is and none was found, the owner is asked for it. */
const asked =
  (kind: Kind, proof: ConnectionDescriptor['proof']): ConnectionDescriptor['proof'] =>
  async (a, c) => {
    try {
      return await proof(a, c);
    } catch (e) {
      const isLost = e instanceof ConnectionError && e.reason === 'server_unreachable';
      throw isLost && enteredIn(c, kind).isGuess ? new ConnectionError('key_missing') : e;
    }
  };

/** Calendars at iCloud and at any other server that speaks CalDAV (rule 32). */
export const davCalendar = (
  p: Omit<CalendarParts, 'backends'>,
  backend: DavCalendar,
): ConnectionDescriptor => {
  const common = calendarOf(p, backend);
  return {
    ...{ id: 'dav', name: 'iCloud and other calendars' },
    aliases: [
      'icloud calendar',
      'apple calendar',
      'caldav',
      'fastmail calendar',
      'yahoo calendar',
      'nextcloud calendar',
    ],
    ...common,
    proof: asked('caldav', common.proof),
    ...plainPart('caldav', 'Calendar server (CalDAV)'),
    stop: () => Promise.resolve(backend.letGo()),
    forget: () => Promise.resolve(backend.letGo()),
  };
};
/** The same for address books, which are only read (rule 36). */
export const davContacts = (
  p: Omit<ContactsParts, 'backends'>,
  backend: DavContacts,
): ConnectionDescriptor => {
  const common = contactsOf(p, backend);
  return {
    ...{ id: 'dav_contacts', name: 'iCloud and other address books' },
    aliases: ['icloud contacts', 'apple contacts', 'carddav', 'icloud address book', 'fastmail contacts'],
    ...common,
    proof: asked('carddav', common.proof),
    ...plainPart('carddav', 'Address book server (CardDAV)'),
    // Whether it still lets us in, without reading everybody in it.
    health: (_a, c) => healthOf(() => backend.stamp(c)),
  };
};
