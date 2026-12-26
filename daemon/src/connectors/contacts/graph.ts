import type { Json, JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { GRAPH_CALENDAR } from '../calendar/graph.ts';
import { type ApiReader, type Provider, listIn, textIn } from '../shared/api-reader.ts';
import type { Book, ContactCard, ContactsBackend } from './types.ts';

// The contacts of Microsoft Graph 1.0. Folders below the first one are left out by `/me/contacts`, so each is asked for.

const ME = '/v1.0/me';
const PAGE = 500;
const MOST_PAGES = 40;
const FIELDS = 'id,displayName,companyName,emailAddresses,businessPhones,homePhones,mobilePhone';

export const GRAPH_CONTACTS: Provider = {
  ...GRAPH_CALENDAR,
  headers: { prefer: 'IdType="ImmutableId"' },
};

export class GraphContacts implements ContactsBackend {
  readonly id = 'graph';
  readonly #client: Pick<ApiReader, 'json'>;
  constructor(client: Pick<ApiReader, 'json'>) {
    this.#client = client;
  }

  async me(c: Credentials): Promise<string> {
    const me = await this.#client.json(c, ME, { $select: 'mail,userPrincipalName' });
    return textIn(me, 'mail') || textIn(me, 'userPrincipalName');
  }
  async count(c: Credentials): Promise<number | null> {
    const answer = await this.#client.json(c, `${ME}/contacts`, { $select: 'id', $top: 1, $count: 'true' });
    const n = answer['@odata.count'];
    if (typeof n === 'number') return n;
    return listIn(answer, 'value').length === 0 ? 0 : null;
  }
  stamp(): Promise<null> {
    return Promise.resolve(null);
  }
  async book(c: Credentials): Promise<Book> {
    const query = { $select: FIELDS, $top: PAGE };
    const first = await this.#pages(c, `${ME}/contacts`, query, MOST_PAGES);
    const folders = await this.#pages(c, `${ME}/contactFolders`, { $select: 'id', $top: 100 }, 2);
    const books = [first];
    for (const f of folders.items) {
      const id = textIn(f, 'id');
      if (id !== '')
        books.push(
          await this.#pages(c, `${ME}/contactFolders/${encodeURIComponent(id)}/contacts`, query, MOST_PAGES),
        );
    }
    const cards = new Map(books.flatMap((b) => b.items.map((x) => [textIn(x, 'id'), cardOf(x)] as const)));
    return { cards: [...cards.values()], all: [folders, ...books].every((b) => b.all) };
  }
  async #pages(
    c: Credentials,
    path: string,
    query: Record<string, string | number>,
    most: number,
  ): Promise<{ items: JsonObject[]; all: boolean }> {
    const items: JsonObject[] = [];
    let page = await this.#client.json(c, path, query);
    for (let n = 1; ; n += 1) {
      items.push(...listIn(page, 'value'));
      const next = textIn(page, '@odata.nextLink');
      if (next === '') return { items, all: true };
      if (n >= most) return { items, all: false };
      page = await this.#client.json(c, next);
    }
  }
}

const textsIn = (v: Json | undefined): string[] =>
  (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && x !== '') as string[];
function cardOf(x: JsonObject): ContactCard {
  const firm = textIn(x, 'companyName');
  return {
    ...{ id: textIn(x, 'id'), name: textIn(x, 'displayName') },
    ...(firm === '' ? {} : { organisation: firm }),
    emails: listIn(x, 'emailAddresses').map((e) => textIn(e, 'address')),
    phones: [x['mobilePhone'], x['businessPhones'], x['homePhones']].flatMap(textsIn),
  };
}
