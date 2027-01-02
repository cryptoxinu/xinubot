import { registerConnection } from '../../connections/registry.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { onNoticeAction } from '../../gateway/mount.ts';
import { mountEntities } from '../../gateway/routes/entities.ts';
import type { Host } from '../../host.ts';
import { idMaker } from '../../ids.ts';
import { type People, StoredPeople } from '../../memory/people.ts';
import { registerContactGroups, registerFacts } from '../../policy/index.ts';
import type { Store } from '../../store/index.ts';
import { callParts } from '../../tasks/teach/call-parts.ts';
import { type ReadAudience, audienceReader } from '../../tools/contacts/audience-reader.ts';
import { CONTACTS_TOOL, contactsTool } from '../../tools/contacts/index.ts';
import { PERSON_AUDIENCE, takeBackAudience } from '../../tools/contacts/said-audience.ts';
import { registerAccountTool } from '../../web/accounts.ts';
import type { Http } from '../../web/http.ts';
import { ApiReader } from '../shared/api-reader.ts';
import { DavClient } from '../dav/client.ts';
import { DavContacts } from '../dav/contacts.ts';
import { davContacts } from '../dav/descriptors.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { contactsDescriptors } from './descriptors.ts';
import { GOOGLE_PEOPLE, GoogleContacts } from './google.ts';
import { GRAPH_CONTACTS, GraphContacts } from './graph.ts';
import { ContactsConnector } from './index.ts';
import { ownAddresses, whoIsIt } from './who.ts';

const HOLDS = { service: 'the address book', thing: 'person', asker: 'contacts' };

/** The owner's address books, and the people of whom they and the mails tell. */
export function wireContacts(
  h: Host,
  o: { http: Http; mask: MaskSecrets; readAudience?: ReadAudience },
): { contacts: ContactsConnector; people: People } {
  const { clock } = h;
  const { http, mask } = o;
  const store = (): Store => h.store;
  const audiences = (r: Reader, space: string) => h.optional('voices')?.audiences(r, space) ?? [];
  const backends = {
    google: new GoogleContacts(new ApiReader({ http, clock, provider: GOOGLE_PEOPLE }, HOLDS)),
    graph: new GraphContacts(new ApiReader({ http, clock, provider: GRAPH_CONTACTS }, HOLDS)),
  };
  const dav = new DavContacts(new DavClient({ http, clock }, 'carddav'));
  const contacts = new ContactsConnector({
    ...{ clock, store, backends: { ...backends, dav }, mask },
    connections: () => h.port('connections'),
  });
  registerContactGroups(contacts.groups);
  const people = new StoredPeople({
    ...{ clock, newId: idMaker(clock), own: ownAddresses },
    divided: whoIsIt({ proposals: () => h.optional('proposals'), choices: audiences }),
  });
  const reader = o.readAudience ?? audienceReader(callParts(h, 'background'));
  /** Where nobody can tell, it is what a bot suggests, and the owner is asked. */
  const readAudience: ReadAudience = async (q) => {
    if (o.readAudience === undefined && h.optional('modelClient') === null) return null;
    try {
      return await reader(q);
    } catch (e) {
      h.log.error('contacts.read_audience', e, { run: q.of.runId });
      return null;
    }
  };
  const parts = { clock, store, contacts };
  for (const d of [...contactsDescriptors({ ...parts, backends }), davContacts(parts, dav)])
    registerConnection(d);
  h.extend('toolRegistry', (r) =>
    r.register(
      contactsTool({
        ...{ store, people, contacts, mask, audiences, proposals: () => h.port('proposals') },
        now: () => clock.now(),
        labels: (threadId) => h.port('labels').read(threadId).labels,
        readAudience,
      }),
    ),
  );
  registerFacts(CONTACTS_TOOL, '*', []);
  onNoticeAction(PERSON_AUDIENCE, (t, card, action) => {
    if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
    takeBackAudience(t, { people, proposals: () => h.port('proposals') }, card);
    return 'final';
  });
  registerAccountTool('contacts', CONTACTS_TOOL);
  h.provide('people', people);
  mountEntities({
    people: () => people,
    hasVoice: (t, space, voice) => h.optional('voices')?.has(t, space, voice) ?? null,
  });
  return { contacts, people };
}
