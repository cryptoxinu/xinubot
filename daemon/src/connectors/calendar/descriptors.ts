import { changeRow, findRow } from '../../connections/rows.ts';
import type { ConnectionDescriptor, Proof } from '../../connections/types.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { type PartOf, failed, healthOf, suitePart } from '../shared/suite-part.ts';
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
interface Of extends PartOf {
  backend: 'google' | 'graph';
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
/** The calendars that are parts of a suite (rule 6). Each is connected for reading. */
export const calendarDescriptors = (p: DescriptorParts): ConnectionDescriptor[] =>
  [GOOGLE, MICROSOFT].map((of) => {
    const backend = p.backends[of.backend];
    return {
      ...suitePart(of, (c) => backend.calendars(c)),
      ...commonOf(p, backend),
      config: () => ({ backend: of.backend }),
    };
  });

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
        const [account, { calendars: all }] = [await backend.me(c), await backend.calendars(c)];
        const usual = all.find((x) => x.isDefault) ?? all[0];
        const item = usual === undefined ? 'There is no calendar yet' : p.mask(usual.name).text;
        return { account, item: item === '' ? 'A calendar without a name' : item };
      } catch (e) {
        throw failed(e);
      }
    },
    health: (_a, c) => healthOf(() => backend.calendars(c)),
    /** Whose calendar it is, for whoever has to know the owner among those who are invited. */
    async catchUp(a, signal) {
      const address = await p.calendar.at(a, (b, c) => b.me(c), { signal });
      p.store().tx((t) => {
        const now = findRow(t, a.id);
        if (now === null || now.state === 'removing' || now.config['address'] === address) return;
        changeRow(t, p.clock, a.id, { config: { address } });
      });
      p.caughtUp(a.id);
    },
    /** Every calendar of the account, those of others with their name (rule 1). */
    async choices(a) {
      const { calendars } = await p.calendar.at(a, (b, c) => b.calendars(c));
      return calendars.map((x) => ({
        ...{ id: x.id, kind: 'calendar' },
        title: x.owner === undefined || x.owner === x.name ? x.name : `${x.name} (${x.owner})`,
      }));
    },
  };
}
