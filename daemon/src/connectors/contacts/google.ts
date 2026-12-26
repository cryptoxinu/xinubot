import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { GOOGLE_CALENDAR } from '../calendar/google.ts';
import { type ApiReader, type Provider, listIn, pageIn, recordsIn, textIn } from '../shared/api-reader.ts';
import type { Book, ContactCard, ContactsBackend } from './types.ts';

// The People API of Google, version 1, as Google publishes it. Only the people whom the owner has saved are read, and not
// the "other contacts" that Google makes of everybody who ever wrote.

const PAGE = 1000;
const MOST_PAGES = 25;
const FIELDS = 'names,emailAddresses,phoneNumbers,organizations';
const PEOPLE = '/v1/people/me/connections';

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
    const cards: ContactCard[] = [];
    let isWhole = true;
    let pageToken = '';
    for (let n = 0; n < MOST_PAGES; n += 1) {
      const page = await this.#client.json(c, PEOPLE, {
        ...{ personFields: FIELDS, pageSize: PAGE },
        ...(pageToken === '' ? {} : { pageToken }),
      });
      const got = pageIn(page, 'connections', { mayLack: true });
      const read = got.items.flatMap((x) => cardOf(x) ?? []);
      cards.push(...read);
      isWhole &&= got.isWhole && read.length === got.items.length;
      pageToken = textIn(page, 'nextPageToken');
      if (pageToken === '') return { cards, all: isWhole };
    }
    return { cards, all: false };
  }
}

/** Null: nobody can read it, and nobody may take it for one without an address. */
function cardOf(x: JsonObject): ContactCard | null {
  const id = textIn(x, 'resourceName');
  const [emails, phones] = [recordsIn(x, 'emailAddresses'), recordsIn(x, 'phoneNumbers')];
  if (id === '' || emails === null || phones === null) return null;
  const [name] = listIn(x, 'names');
  const [organisation] = listIn(x, 'organizations');
  const firm = textIn(organisation, 'name');
  return {
    ...{ id, name: textIn(name, 'displayName') },
    ...(firm === '' ? {} : { organisation: firm }),
    emails: emails.map((e) => textIn(e, 'value')),
    // Google knows the country of the owner's account, which is the better guess.
    phones: phones.map((p) => textIn(p, 'canonicalForm') || textIn(p, 'value')),
  };
}
