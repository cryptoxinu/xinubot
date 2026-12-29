import { registerConnection } from '../../connections/registry.ts';
import { bringSuites } from '../../connections/suites/bring.ts';
import { registerSystemJob } from '../../engine/module.ts';
import { XinuError } from '../../errors.ts';
import { onNoticeAction } from '../../gateway/mount.ts';
import type { DaemonModule } from '../../host.ts';
import type { Store } from '../../store/index.ts';
import { CALENDAR_TOOL, calendarTool } from '../../tools/calendar/index.ts';
import { registerCalendarPolicy } from '../../tools/calendar/policy.ts';
import { dropSpent } from '../../tools/calendar/number.ts';
import { CALENDAR_CHANGED, CalendarUndo } from '../../tools/calendar/undo.ts';
import { forgetAudienceNotices } from '../../tools/contacts/said-audience.ts';
import { registerBriefSection } from '../../scheduler/brief.ts';
import { registerBehindKey, registerTriggerSource } from '../../scheduler/triggers/port.ts';
import { registerAccountTool } from '../../web/accounts.ts';
import { registerLinks } from '../../web/address-record.ts';
import { Http } from '../../web/http.ts';
import type { ReadAudience } from '../../tools/contacts/audience-reader.ts';
import type { ContactsConnector } from '../contacts/index.ts';
import { mailOf } from '../contacts/who.ts';
import { wireContacts } from '../contacts/wire.ts';
import { DavCalendar } from '../dav/calendar.ts';
import { DavClient } from '../dav/client.ts';
import { davCalendar } from '../dav/descriptors.ts';
import { type MaskSecrets, masker } from '../shared/mask.ts';
import { CalendarClient } from './client.ts';
import { calendarDescriptors } from './descriptors.ts';
import { GOOGLE_CALENDAR, GoogleCalendar } from './google.ts';
import { GRAPH_CALENDAR, GraphCalendar } from './graph.ts';
import { CalendarConnector } from './index.ts';
import { linksIn } from './links.ts';
import { todaySection } from './today.ts';
import { dropStarts } from './started-by.ts';
import { calendarSource, runsBehindKey } from './trigger.ts';

/** What this part gives to others. */
export interface CalendarPort {
  connector: CalendarConnector;
  contacts: ContactsConnector;
}
declare module '../../host.ts' {
  interface PortMap {
    calendar: CalendarPort;
  }
}

/** The owner's calendars: read for any question, and changed only by actions that the policy allows one by one. */
export function calendarModule(o: {
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
  /** Only a test gives it: plays the model that reads whether the owner says who somebody is. */
  readAudience?: ReadAudience;
}): DaemonModule {
  let undo: CalendarUndo | null = null;
  return {
    name: 'calendar-contacts',
    core: false,
    requires: ['policy', 'toolRegistry', 'redactor', 'proposals', 'labels'],
    wants: ['connections', 'guardedDialer'],
    wire(h) {
      const { clock } = h;
      const store = (): Store => h.store;
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const mask: MaskSecrets = (text) => masker(h.port('redactor'))(text);
      const backends = {
        google: new GoogleCalendar(new CalendarClient({ http, clock, provider: GOOGLE_CALENDAR })),
        graph: new GraphCalendar(new CalendarClient({ http, clock, provider: GRAPH_CALENDAR })),
      };
      // iCloud, and any other server that speaks CalDAV.
      const dav: DavCalendar = new DavCalendar(new DavClient({ http, clock }, 'caldav'), {
        clock,
        zone: (): string => calendar.zone(),
      });
      const calendar: CalendarConnector = new CalendarConnector({
        ...{ clock, store, backends: { ...backends, dav }, mask },
        connections: () => h.port('connections'),
      });
      const taking = new CalendarUndo({ clock, store, calendar, log: () => h.log });
      undo = taking;

      const { contacts, people } = wireContacts(h, {
        ...{ http, mask },
        ...(o.readAudience === undefined ? {} : { readAudience: o.readAudience }),
      });

      bringSuites(() => h.port('connections').ask);
      const parts = { clock, store, calendar, mask, caughtUp: () => undefined };
      for (const d of [...calendarDescriptors({ ...parts, backends }), davCalendar(parts, dav)])
        registerConnection(d);

      const tool = calendarTool({
        ...{ clock, store, calendar, undo: taking },
        askForMore: (id) => h.port('connections').reportFailure(id, 'more_access_needed'),
        addressesOf: (space, person) => mailOf(h.store, people, space, person),
        lookAgain: (id) => h.port('engine').lookAgain(id),
        log: () => h.log,
        // An event that begins in a few minutes may have just been put in.
        changed: () => {
          for (const name of ['calendar:calendar', 'calendar:suite'] as const)
            h.optional('sourceChanged')?.(name);
        },
      });
      h.extend('toolRegistry', (r) => r.register(tool));
      registerCalendarPolicy(CALENDAR_TOOL, { store, calendar });
      // An address in an invitation is one that a stranger chose, so no page is opened by itself to show it.
      registerLinks(CALENDAR_TOOL, linksIn, { opens: false });
      registerAccountTool('calendar', CALENDAR_TOOL);
      registerBriefSection('Today', todaySection({ calendar }));
      const times = calendarSource({ clock, store, calendar });
      registerTriggerSource('calendar:calendar', times);
      registerTriggerSource('calendar:suite', times);
      registerBehindKey('cal', runsBehindKey);
      onNoticeAction(
        CALENDAR_CHANGED,
        (t, card, action) => {
          if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
          return taking.press(t, card);
        },
        { alsoSettled: true },
      );
      registerSystemJob('calendar.undo', 'daily@04:25', () =>
        Promise.try(() => {
          taking.sweep();
          h.store.tx((t) => {
            dropSpent(t, clock.now());
            dropStarts(t, clock.now());
            forgetAudienceNotices(t);
          });
        }),
      );
      h.provide('calendar', { connector: calendar, contacts });
    },
    work() {
      // Not waited for: a service that does not answer must not keep the tools from their start.
      void undo?.resume();
      return Promise.resolve();
    },
    async stop() {
      await undo?.stop();
    },
  };
}
