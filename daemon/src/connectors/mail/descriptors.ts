import { ConnectionError, reasonOf } from '../../connections/oauth.ts';
import { changeRow, findRow, rootOf } from '../../connections/rows.ts';
import type {
  Account,
  Allowed,
  ConnectionDescriptor,
  ConnectionReason,
  Credentials,
  Proof,
} from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { sameHandle } from '../../voices/addresses.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { ProviderRefused } from './client.ts';
import { enteredIn } from './imap/index.ts';
import { type MailConnector, configOf, notedFrom, ownIn } from './index.ts';
import { endSwitches } from './switches.ts';
import type { MailBackend } from './types.ts';

export interface DescriptorParts {
  clock: Clock;
  store: () => Store;
  mail: MailConnector;
  backends: Readonly<Record<MailBackend['id'], MailBackend>>;
  mask: MaskSecrets;
}
interface Of {
  id: string;
  name: string;
  suite: string;
  backend: MailBackend['id'];
  read: Rights;
  /** Asked for when the owner allows sending, and never before (rule 21). */
  write: Rights;
}
interface Rights {
  scopes: readonly string[];
  /** Each row: any of these is enough. */
  enough: readonly (readonly string[])[];
}
const POLL_SECONDS = 60;

const GOOGLE_MAIL: Of = {
  ...{ id: 'google_mail', name: 'Gmail', suite: 'google', backend: 'gmail' },
  read: {
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    enough: [
      [
        'https://www.googleapis.com/auth/gmail.readonly',
        // Somebody may have allowed more at an earlier time, and Google then names that.
        'https://www.googleapis.com/auth/gmail.modify',
        'https://mail.google.com/',
      ],
    ],
  },
  // It reads, sends and changes labels, and cannot delete anything for good.
  write: {
    scopes: ['https://www.googleapis.com/auth/gmail.modify'],
    enough: [['https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/']],
  },
};
const GRAPH = 'https://graph.microsoft.com/';
const MICROSOFT_MAIL: Of = {
  ...{ id: 'microsoft_mail', name: 'Outlook mail', suite: 'microsoft', backend: 'graph' },
  // The second is for the addresses of the owner, without which they would be a stranger in their own mail.
  read: {
    scopes: [`${GRAPH}Mail.Read`, `${GRAPH}User.Read`],
    enough: [
      ['mail.read', 'mail.readwrite'],
      ['user.read', 'user.readwrite'],
    ],
  },
  write: {
    scopes: [`${GRAPH}Mail.ReadWrite`, `${GRAPH}Mail.Send`, `${GRAPH}User.Read`],
    enough: [['mail.readwrite'], ['mail.send'], ['user.read', 'user.readwrite']],
  },
};
const ASKS = ['sends a mail', 'labels or archives a mail'];
/** Microsoft names what it gave without its address, and in letters of its own choice. */
const plainScope = (s: string): string =>
  s.toLowerCase().startsWith(GRAPH) ? s.slice(GRAPH.length).toLowerCase() : s.toLowerCase();

/** What stands between this account and being read, as Connections calls it. */
const failed = (e: unknown): unknown =>
  // A service that is busy or broken lets nobody in for now; that is no fault of the owner's sign-in.
  // An address that is not on the internet is no mail server that anybody can reach from here.
  e instanceof ProviderRefused ||
  (e instanceof XinuError && ['provider_error', 'policy_blocked'].includes(e.code))
    ? new ConnectionError('server_unreachable')
    : e;

/** The mail accounts that can be connected (rule 3). Two are parts of a suite, and none reads anything but mail. */
export function mailDescriptors(p: DescriptorParts): ConnectionDescriptor[] {
  return [...[GOOGLE_MAIL, MICROSOFT_MAIL].map((of) => partOf(p, of)), otherMail(p)];
}

function partOf(p: DescriptorParts, of: Of): ConnectionDescriptor {
  const backend = p.backends[of.backend];
  const canRead = async (c: Credentials): Promise<Allowed> => {
    try {
      await backend.newestInInbox(c);
      return 'yes';
    } catch (e) {
      const reason = reasonOf(failed(e));
      return reason === 'more_access_needed' || reason === 'admin_must_approve' ? 'no' : 'unknown';
    }
  };
  return {
    ...{ id: of.id, name: of.name, suite: of.suite, signIn: 'oauth' },
    ...common(p, of.backend),
    can: { reads: ['your mail'], asks: ASKS },
    oauth: (_a, use) => ({ scopes: [...(use === 'read_write' ? of.write : of.read).scopes] }),
    async granted(_a, c, scopes, use) {
      // Whether it may send is seen only by sending, so without the words of the provider nobody says yes to that.
      if (scopes === null) return use === 'read' ? canRead(c) : 'unknown';
      const given = scopes.map(plainScope);
      return (use === 'read_write' ? of.write : of.read).enough.every((any) =>
        any.some((s) => given.includes(s)),
      )
        ? 'yes'
        : 'no';
    },
  };
}
/** A mailbox with a server of its own, iCloud before all. The owner makes a password for this one program. */
function otherMail(p: DescriptorParts): ConnectionDescriptor {
  return {
    ...{ id: 'imap_mail', name: 'iCloud and other mail', signIn: 'key' },
    aliases: ['icloud', 'icloud mail', 'apple mail', 'imap', 'fastmail', 'yahoo mail', 'gmx', 'web.de'],
    ...common(p, 'imap'),
    keyPage: 'https://account.apple.com/account/manage',
    entries: [
      { name: 'address', label: 'Mail address', secret: false },
      { name: 'password', label: 'App password', secret: true },
      { name: 'server', label: 'Mail server (IMAP), only if it is asked for', secret: false, optional: true },
    ],
    note: 'Make a password for Xinu Bot alone at your provider. For iCloud: "Sign-In and Security", then "App-Specific Passwords".',
    removeBy: 'delete the app password in the settings of your mail provider.',
    async identity(_a, c) {
      const { address, host } = enteredIn(c);
      return Promise.resolve({ service: 'imap', tenant: host, principal: address, shown: address });
    },
  };
}
/** What all of them have in common: that they are there to read, and how it is seen that this works. */
function common(
  p: DescriptorParts,
  id: MailBackend['id'],
): Pick<
  ConnectionDescriptor,
  'group' | 'accountKind' | 'route' | 'can' | 'config' | 'proof' | 'health' | 'catchUp' | 'otherPerson'
> {
  const backend = p.backends[id];
  return {
    ...{ group: 'mail', accountKind: 'mail', route: 'built_in' },
    can: { reads: ['your mail'], asks: ['sends a mail'] },
    config: () => ({ backend: id, use: 'read', pollSeconds: POLL_SECONDS }),
    async proof(_a, c): Promise<Proof> {
      try {
        const [profile, newest] = [await backend.profile(c), await backend.newestInInbox(c)];
        const item = newest === null ? 'The inbox is empty' : p.mask(newest.subject).text;
        return { account: profile.address, item: item === '' ? 'A mail without a subject' : item };
      } catch (e) {
        throw failed(e);
      }
    },
    async health(_a, c): Promise<ConnectionReason | null> {
      try {
        await backend.newestInInbox(c);
        return null;
      } catch (e) {
        const met = failed(e);
        if (met instanceof ConnectionError) return met.reason;
        throw met;
      }
    },
    /** After a sign-in and after a pause. Whoever waits for new mail goes on by themself. */
    catchUp: (a) => readAddress(p, a),
    otherPerson: (t, a) => endSwitches(t, a, 'person'),
  };
}

/** Asks whose mailbox it is, and notes that beside the sign-in under which it was said. */
export async function readAddress(
  p: Pick<DescriptorParts, 'clock' | 'store' | 'mail'>,
  a: Account,
): Promise<void> {
  const { binding } = p.store().readTx((r) => rootOf(r, a));
  const profile = await p.mail.at(a, (b, c) => b.profile(c), { binding });
  p.store().tx((t) => {
    const now = findRow(t, a.id);
    // Whoever has signed in meanwhile is asked for themself.
    if (now === null || now.state === 'removing' || rootOf(t, now).binding !== binding) return;
    const config = { ...ownIn(profile), readUnder: now.binding };
    const { address, ownAddresses, name, readUnder } = configOf(now);
    if (JSON.stringify(config) === JSON.stringify({ address, ownAddresses, name, readUnder })) return;
    changeRow(t, p.clock, a.id, { config });
    // The same person with another address: the owner has switched it on for the one of before. What another person
    // left here is over by now, and what the owner has signed since is meant for this one.
    const before = notedFrom(now);
    if (before !== null && !sameHandle(before.address, config.address)) endSwitches(t, now, 'address');
  });
}
