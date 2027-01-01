import { changeRow, findRow } from '../../connections/rows.ts';
import type { ConnectionDescriptor, Proof } from '../../connections/types.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { parseHandle } from '../shared/handles.ts';
import { type PartOf, failed, healthOf, suitePart } from '../shared/suite-part.ts';
import type { ContactsConnector } from './index.ts';
import type { ContactsBackend } from './types.ts';

export interface DescriptorParts {
  clock: Clock;
  store: () => Store;
  contacts: ContactsConnector;
  backends: Readonly<Record<'google' | 'graph', ContactsBackend>>;
}
interface Of extends PartOf {
  backend: 'google' | 'graph';
  aliases: string[];
}
const GOOGLE = 'https://www.googleapis.com/auth/contacts.readonly';
const M = 'https://graph.microsoft.com/';
// Both only read, whatever is asked for: nothing here can change an address book.
const PARTS: readonly Of[] = [
  {
    ...{ id: 'google_contacts', name: 'Google Contacts', suite: 'google', backend: 'google' },
    aliases: ['contacts', 'address book', 'google address book'],
    scopes: { read: [GOOGLE], read_write: [GOOGLE] },
    enough: {
      read: [[GOOGLE, 'https://www.googleapis.com/auth/contacts']],
      read_write: [[GOOGLE, 'https://www.googleapis.com/auth/contacts']],
    },
  },
  {
    ...{ id: 'microsoft_contacts', name: 'Outlook contacts', suite: 'microsoft', backend: 'graph' },
    aliases: ['contacts', 'address book', 'outlook address book', 'outlook people'],
    scopes: {
      read: [`${M}Contacts.Read`, `${M}User.Read`],
      read_write: [`${M}Contacts.Read`, `${M}User.Read`],
    },
    enough: {
      read: [
        ['contacts.read', 'contacts.readwrite'],
        ['user.read', 'user.readwrite'],
      ],
      read_write: [
        ['contacts.read', 'contacts.readwrite'],
        ['user.read', 'user.readwrite'],
      ],
    },
  },
];

/** The address books that are parts of a suite. */
export const contactsDescriptors = (p: DescriptorParts): ConnectionDescriptor[] =>
  PARTS.map((of) => {
    const backend = p.backends[of.backend];
    return {
      ...suitePart(of, (c) => backend.count(c)),
      ...commonOf(p, backend),
      aliases: of.aliases,
      config: () => ({ backend: of.backend }),
    };
  });

/** What every address book has in common, whichever service it is at. */
export function commonOf(
  p: Omit<DescriptorParts, 'backends'>,
  backend: ContactsBackend,
): Pick<
  ConnectionDescriptor,
  'group' | 'accountKind' | 'route' | 'can' | 'proof' | 'health' | 'catchUp' | 'stop' | 'forget'
> {
  const letGo = (a: { id: string }): Promise<void> => {
    p.contacts.forget(a.id);
    return Promise.resolve();
  };
  return {
    ...{ group: 'other', accountKind: 'contacts', route: 'built_in' },
    can: { reads: ['the names, addresses and telephone numbers in your address book'], asks: [] },
    async proof(_a, c): Promise<Proof> {
      try {
        const [account, count] = [await backend.me(c), await backend.count(c)];
        if (count === null) return { account, item: 'Your address book' };
        const people = `${count} ${count === 1 ? 'person' : 'people'}`;
        return { account, item: count === 0 ? 'Nobody is in it yet' : people };
      } catch (e) {
        throw failed(e);
      }
    },
    health: (_a, c) => healthOf(() => backend.count(c)),
    /** Whose book it is: their own card in it is nobody else. */
    async catchUp(a, signal) {
      const shown = await p.contacts.at(a, (b, c) => b.me(c), { signal });
      const address = parseHandle('email', shown)?.value ?? shown;
      p.store().tx((t) => {
        const now = findRow(t, a.id);
        if (now === null || now.state === 'removing' || now.config['address'] === address) return;
        changeRow(t, p.clock, a.id, { config: { address } });
      });
    },
    stop: letGo,
    forget: letGo,
  };
}
