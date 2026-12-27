import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { GOOGLE_CALENDAR } from '../calendar/google.ts';
import {
  type ApiReader,
  type Provider,
  listIn,
  objectIn,
  pageIn,
  recordsIn,
  textIn,
} from '../shared/api-reader.ts';
import type { Book, BookGroup, ContactCard, ContactsBackend, GroupBook } from './types.ts';
import { BookReading, valuesOn } from './whole.ts';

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
    return (await this.#people(c, FIELDS)).reading.book;
  }
  async groups(c: Credentials): Promise<GroupBook> {
    const groups = await this.#pages(c, GROUPS, 'contactGroups', { groupFields: 'name,groupType' });
    const { reading, items } = await this.#people(c, `${FIELDS},memberships`);
    reading.part(groups.all);
    const members = new Map<string, Set<string>>();
    for (const x of items) {
      const of = recordsIn(x, 'memberships');
      reading.part(of !== null);
      for (const m of of ?? []) {
        const id = textIn(objectIn(m, 'contactGroupMembership'), 'contactGroupResourceName');
        members.set(id, (members.get(id) ?? new Set()).add(textIn(x, 'resourceName')));
      }
    }
    // In an organisation the owner can hand the whole book to somebody else, and no answer here says whether they have.
    const claims = c.claims();
    const ownersAlone = claims !== null && claims['hd'] === undefined;
    return {
      ...reading.book,
      // The others are Google's own, and it puts people in them by itself.
      groups: groups.items
        .filter((g) => textIn(g, 'groupType') === 'USER_CONTACT_GROUP')
        .map((g): BookGroup => {
          const id = textIn(g, 'resourceName');
          return { id, name: textIn(g, 'name'), members: members.get(id) ?? new Set(), ownersAlone };
        }),
    };
  }
  /**
   * The people of the book, the same for a search and for a group. Without `sources` Google adds what people say of
   * themselves in their own profile, and that is not the owner's word.
   */
  async #people(c: Credentials, fields: string): Promise<{ reading: BookReading; items: JsonObject[] }> {
    const { items, all } = await this.#pages(c, PEOPLE, 'connections', {
      ...{ personFields: fields, sources: `READ_SOURCE_TYPE_${OWN}` },
    });
    const reading = new BookReading();
    reading.part(all);
    for (const x of items) {
      reading.add(cardOf(x));
      // Of one without a source nobody knows the writer.
      reading.part(ADDRESSES.every((k) => (recordsIn(x, k) ?? []).every((f) => writerOf(f) !== '')));
    }
    return { reading, items };
  }
  async #pages(
    c: Credentials,
    path: string,
    list: string,
    query: Record<string, string>,
  ): Promise<{ items: JsonObject[]; all: boolean }> {
    const items: JsonObject[] = [];
    let isWhole = true;
    let pageToken = '';
    for (let n = 0; n < MOST_PAGES; n += 1) {
      const page = await this.#client.json(c, path, {
        ...{ ...query, pageSize: PAGE },
        ...(pageToken === '' ? {} : { pageToken }),
      });
      const got = pageIn(page, list, { mayLack: true, next: 'nextPageToken' });
      items.push(...got.items);
      isWhole &&= got.isWhole;
      pageToken = got.next;
      if (pageToken === '') return { items, all: isWhole };
    }
    return { items, all: false };
  }
}

const ADDRESSES = ['emailAddresses', 'phoneNumbers'];
/** Who has written this into the card. */
const writerOf = (field: JsonObject): string =>
  textIn(objectIn(objectIn(field, 'metadata'), 'source'), 'type');

/** The card with what the owner has written into it. Null: nobody can read it. */
function cardOf(x: JsonObject): ContactCard | null {
  const id = textIn(x, 'resourceName');
  const own = (k: string): JsonObject[] | null =>
    recordsIn(x, k)?.filter((f) => ['', OWN].includes(writerOf(f))) ?? null;
  const [mails, numbers] = [own('emailAddresses'), own('phoneNumbers')];
  const emails = valuesOn(mails, 'value');
  // Google knows the country of the owner's account, which is the better guess.
  const phones = valuesOn(
    numbers?.map((p) => ({ value: p['canonicalForm'] ?? p['value'] ?? null })) ?? null,
    'value',
  );
  if (id === '' || emails === null || phones === null) return null;
  const [name] = listIn(x, 'names');
  const [organisation] = listIn(x, 'organizations');
  const firm = textIn(organisation, 'name');
  return {
    ...{ id, name: textIn(name, 'displayName') },
    ...(firm === '' ? {} : { organisation: firm }),
    ...{ emails, phones },
  };
}
