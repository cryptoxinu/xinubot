import { ConnectionError, reasonOf } from '../../connections/oauth.ts';
import { changeRow, findRow } from '../../connections/rows.ts';
import type {
  Allowed,
  ConnectionDescriptor,
  ConnectionReason,
  Credentials,
  Proof,
  Use,
} from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { ProviderRefused } from '../shared/api-reader.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import type { CalendarConnector } from './index.ts';
import type { CalendarBackend } from './types.ts';

export interface DescriptorParts {
  clock: Clock;
  store: () => Store;
  calendar: CalendarConnector;
  backends: Readonly<Record<'google' | 'graph', CalendarBackend>>;
  mask: MaskSecrets;
  /** After a sign-in: somebody may want to look at once. */
  caughtUp: (accountId: string) => void;
}
interface Of {
  id: string;
  name: string;
  suite: string;
  backend: 'google' | 'graph';
  /** What is asked for, for each use. The second is asked for with the first change and never before it. */
  scopes: Readonly<Record<Use, readonly string[]>>;
  /** Each row: any of these is enough. */
  enough: Readonly<Record<Use, readonly (readonly string[])[]>>;
}
const G = 'https://www.googleapis.com/auth/';
const GOOGLE: Of = {
  ...{ id: 'google_calendar', name: 'Google Calendar', suite: 'google', backend: 'google' },
  scopes: {
    // The second says who else can see a calendar. Without it a bot asks before each change.
    read: [`${G}calendar.readonly`, `${G}calendar.acls.readonly`],
    read_write: [`${G}calendar.readonly`, `${G}calendar.acls.readonly`, `${G}calendar.events`],
  },
  enough: {
    read: [[`${G}calendar.readonly`, `${G}calendar`]],
    read_write: [
      [`${G}calendar.readonly`, `${G}calendar`],
      [`${G}calendar.events`, `${G}calendar`],
    ],
  },
};
const M = 'https://graph.microsoft.com/';
const MICROSOFT: Of = {
  ...{ id: 'microsoft_calendar', name: 'Outlook calendar', suite: 'microsoft', backend: 'graph' },
  scopes: {
    read: [`${M}Calendars.Read`, `${M}User.Read`],
    read_write: [`${M}Calendars.ReadWrite`, `${M}User.Read`],
  },
  enough: {
    read: [
      ['calendars.read', 'calendars.readwrite'],
      ['user.read', 'user.readwrite'],
    ],
    read_write: [['calendars.readwrite'], ['user.read', 'user.readwrite']],
  },
};
/** Microsoft names what it gave without its address, and in letters of its own choice. */
const plainScope = (s: string): string =>
  s.toLowerCase().startsWith(M) ? s.slice(M.length).toLowerCase() : s.startsWith(G) ? s : s.toLowerCase();

/** What stands between this account and being read, as Connections calls it. */
export const failed = (e: unknown): unknown =>
  e instanceof ProviderRefused ||
  (e instanceof XinuError && ['provider_error', 'policy_blocked'].includes(e.code))
    ? new ConnectionError('server_unreachable')
    : e;

/** The calendars that are parts of a suite (rule 6). Each is connected for reading. */
export const calendarDescriptors = (p: DescriptorParts): ConnectionDescriptor[] =>
  [GOOGLE, MICROSOFT].map((of) => partOf(p, of));

function partOf(p: DescriptorParts, of: Of): ConnectionDescriptor {
  const backend = p.backends[of.backend];
  const canRead = async (c: Credentials): Promise<Allowed> => {
    try {
      await backend.calendars(c);
      return 'yes';
    } catch (e) {
      const reason = reasonOf(failed(e));
      return reason === 'more_access_needed' || reason === 'admin_must_approve' ? 'no' : 'unknown';
    }
  };
  return {
    ...{ id: of.id, name: of.name, suite: of.suite, signIn: 'oauth' },
    ...commonOf(p, backend),
    config: () => ({ backend: of.backend }),
    oauth: (_a, use) => ({ scopes: [...of.scopes[use]] }),
    async granted(_a, c, scopes, use) {
      // Writing is never guessed: the service has to say it.
      if (scopes === null) return use === 'read' ? canRead(c) : 'unknown';
      const given = scopes.map(plainScope);
      return of.enough[use].every((any) => any.some((s) => given.includes(s))) ? 'yes' : 'no';
    },
  };
}

/** What every calendar account has in common, whichever service it is at. */
export function commonOf(
  p: Omit<DescriptorParts, 'backends'>,
  backend: CalendarBackend,
): Pick<
  ConnectionDescriptor,
  'group' | 'accountKind' | 'route' | 'can' | 'proof' | 'health' | 'catchUp' | 'choices'
> {
  return {
    ...{ group: 'calendar', accountKind: 'calendar', route: 'built_in' },
    can: {
      reads: ['your calendars'],
      asks: backend.invites
        ? ['invites or tells anybody', 'answers an invitation']
        : ['changes a calendar that others can see', 'deletes an event'],
    },
    async proof(_a, c): Promise<Proof> {
      try {
        const [account, all] = [await backend.me(c), await backend.calendars(c)];
        const usual = all.find((x) => x.isDefault) ?? all[0];
        const item = usual === undefined ? 'There is no calendar yet' : p.mask(usual.name).text;
        return { account, item: item === '' ? 'A calendar without a name' : item };
      } catch (e) {
        throw failed(e);
      }
    },
    async health(_a, c): Promise<ConnectionReason | null> {
      try {
        await backend.calendars(c);
        return null;
      } catch (e) {
        const met = failed(e);
        if (met instanceof ConnectionError) return met.reason;
        throw met;
      }
    },
    /** Whose calendar it is, for whoever has to know the owner among those who are invited. */
    async catchUp(a) {
      const address = await p.calendar.at(a, (b, c) => b.me(c));
      p.store().tx((t) => {
        const now = findRow(t, a.id);
        if (now === null || now.state === 'removing' || now.config['address'] === address) return;
        changeRow(t, p.clock, a.id, { config: { address } });
      });
      p.caughtUp(a.id);
    },
    /** Every calendar of the account, those of others with their name (rule 1). */
    async choices(a) {
      const all = await p.calendar.at(a, (b, c) => b.calendars(c));
      return all.map((x) => ({
        ...{ id: x.id, kind: 'calendar' },
        title: x.owner === undefined || x.owner === x.name ? x.name : `${x.name} (${x.owner})`,
      }));
    },
  };
}
