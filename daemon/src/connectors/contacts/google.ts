import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { GOOGLE_CALENDAR } from '../calendar/google.ts';
import { type ApiReader, type Provider, listIn, objectIn, textIn } from '../shared/api-reader.ts';
import type { Book, BookGroup, ContactCard, ContactsBackend, GroupBook } from './types.ts';

// The People API of Google, version 1, as Google publishes it. Only the people whom the owner has saved are read, and not
// the "other contacts" that Google makes of everybody who ever wrote.

const PAGE = 1000;
const MOST_PAGES = 25;
const FIELDS = 'names,emailAddresses,phoneNumbers,organizations';
const PEOPLE = '/v1/people/me/connections';
const GROUPS = '/v1/contactGroups';
/** What Google calls the source of whatever the owner has written into a card. */
const OWN = 'CONTACT';

/** Its refusals are written as those of the calendar. */
export const GOOGLE_PEOPLE: Provider = { ...GOOGLE_CALENDAR, origin: 'https://people.googleapis.com' };

export class GoogleContacts implements ContactsBackend {
  readonly id = 'google';
  readonly #client: Pick<ApiReader, 'json'>;
  constructor(client: Pick<ApiReader, 'json'>) {
    this.#client = client;
  }

  /** The sign-in itself says whose account it is. */
  me(c: Credentials): Promise<string> {
    const email = c.claims()?.['email'];
    return Promise.resolve(typeof email === 'string' ? email : '');
  }
  async count(c: Credentials): Promise<number | null> {
    const answer = await this.#client.json(c, PEOPLE, { personFields: 'names', pageSize: 1 });
    const { totalItems, totalPeople } = answer;
    if (typeof totalItems === 'number') return totalItems;
    if (typeof totalPeople === 'number') return totalPeople;
    // An empty book has no number at all.
    return listIn(answer, 'connections').length === 0 ? 0 : null;
  }
  stamp(): Promise<null> {
    return Promise.resolve(null);
  }
  async book(c: Credentials): Promise<Book> {
    const { items, all } = await this.#pages(c, PEOPLE, 'connections', { personFields: FIELDS });
    return { cards: items.map(cardOf), all };
  }
  /** Without `sources` Google adds what people say of themselves in their own profile, and that is not the owner's word. */
  async groups(c: Credentials): Promise<GroupBook> {
    const groups = await this.#pages(c, GROUPS, 'contactGroups', { groupFields: 'name,groupType' });
    const people = await this.#pages(c, PEOPLE, 'connections', {
      ...{ personFields: 'names,emailAddresses,memberships', sources: `READ_SOURCE_TYPE_${OWN}` },
    });
    const members = new Map<string, Set<string>>();
    for (const x of people.items)
      for (const m of listIn(x, 'memberships')) {
        const id = textIn(objectIn(m, 'contactGroupMembership'), 'contactGroupResourceName');
        members.set(id, (members.get(id) ?? new Set()).add(textIn(x, 'resourceName')));
      }
    // In an organisation the owner can hand the whole book to somebody else, and no answer here says whether they have.
    const claims = c.claims();
    const ownersAlone = claims !== null && claims['hd'] === undefined;
    return {
      cards: people.items.map((x) =>
        cardOf({ ...x, emailAddresses: listIn(x, 'emailAddresses').filter(isOwn) }),
      ),
      all: groups.all && people.all,
      // The others are Google's own, and it puts people in them by itself.
      groups: groups.items
        .filter((g) => textIn(g, 'groupType') === 'USER_CONTACT_GROUP')
        .map((g): BookGroup => {
          const id = textIn(g, 'resourceName');
          return { id, name: textIn(g, 'name'), members: members.get(id) ?? new Set(), ownersAlone };
        }),
    };
  }
  async #pages(
    c: Credentials,
    path: string,
    list: string,
    query: Record<string, string>,
  ): Promise<{ items: JsonObject[]; all: boolean }> {
    const items: JsonObject[] = [];
    let pageToken = '';
    for (let n = 0; n < MOST_PAGES; n += 1) {
      const page = await this.#client.json(c, path, {
        ...{ ...query, pageSize: PAGE },
        ...(pageToken === '' ? {} : { pageToken }),
      });
      items.push(...listIn(page, list));
      pageToken = textIn(page, 'nextPageToken');
      if (pageToken === '') return { items, all: true };
    }
    return { items, all: false };
  }
}

/** Whether the owner has written this into the card. One without a source is of no known writer. */
const isOwn = (field: JsonObject): boolean =>
  textIn(objectIn(objectIn(field, 'metadata'), 'source'), 'type') === OWN;

function cardOf(x: JsonObject): ContactCard {
  const [name] = listIn(x, 'names');
  const [organisation] = listIn(x, 'organizations');
  const firm = textIn(organisation, 'name');
  return {
    ...{ id: textIn(x, 'resourceName'), name: textIn(name, 'displayName') },
    ...(firm === '' ? {} : { organisation: firm }),
    emails: listIn(x, 'emailAddresses').map((e) => textIn(e, 'value')),
    // Google knows the country of the owner's account, which is the better guess.
    phones: listIn(x, 'phoneNumbers').map((p) => textIn(p, 'canonicalForm') || textIn(p, 'value')),
  };
}
