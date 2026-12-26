import type { Json, JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { PERSONAL_TENANT } from '../../connections/suites/microsoft.ts';
import { GRAPH_CALENDAR } from '../calendar/graph.ts';
import { type ApiReader, type Provider, listIn, pageIn, recordsIn, textIn } from '../shared/api-reader.ts';
import type { Book, BookGroup, ContactCard, ContactsBackend, GroupBook } from './types.ts';

// The contacts of Microsoft Graph 1.0. Folders below the first one are left out by `/me/contacts`, so each is asked for.

const ME = '/v1.0/me';
const PAGE = 500;
const MOST_PAGES = 40;
const MOST_FOLDERS = 200;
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
    const read = books.flatMap((b) => b.items.map(cardOf));
    const cards = new Map(read.flatMap((x) => (x === null ? [] : [[x.id, x] as const])));
    const isWhole =
      [folders, ...books].every((b) => b.all) &&
      !read.includes(null) &&
      folders.items.every((f) => textIn(f, 'id') !== '');
    return { cards: [...cards.values()], all: isWhole };
  }
  /**
   * A folder below the first one is a group, and so is a category. The first folder is none, as everybody is in it.
   */
  async groups(c: Credentials): Promise<GroupBook> {
    const cards = new Map<string, ContactCard>();
    const groups = new Map<string, BookGroup & { members: Set<string> }>();
    // Of an account of an organisation nobody can ask here with whom the owner shares a folder.
    const ownersAlone = c.claims()?.['tid'] === PERSONAL_TENANT;
    let all = true;
    const join = (id: string, name: string, card?: string): void => {
      const g = groups.get(id) ?? { id, name, members: new Set<string>(), ownersAlone };
      groups.set(id, g);
      if (card !== undefined) g.members.add(card);
    };
    const read = async (path: string, folder: { id: string; name: string } | null): Promise<void> => {
      const query = { $select: `${FIELDS},categories`, $top: PAGE };
      const found = await this.#pages(c, `${path}/contacts`, query, MOST_PAGES);
      all &&= found.all;
      if (folder !== null) join(folder.id, folder.name);
      for (const x of found.items) {
        const card = cardOf(x);
        all &&= card !== null;
        if (card === null) continue;
        cards.set(card.id, card);
        if (folder !== null) join(folder.id, folder.name, card.id);
        for (const name of textsIn(x['categories'])) join(`category ${name}`, name, card.id);
      }
    };
    await read(ME, null);
    const below = [`${ME}/contactFolders`];
    for (let at = below.shift(); at !== undefined; at = below.shift()) {
      const folders = await this.#pages(c, at, { $select: 'id,displayName', $top: 100 }, 2);
      all &&= folders.all;
      for (const f of folders.items) {
        const id = textIn(f, 'id');
        all &&= id !== '';
        if (id === '' || groups.has(`folder ${id}`)) continue;
        if (groups.size >= MOST_FOLDERS) return { cards: [...cards.values()], all: false, groups: [] };
        const path = `${ME}/contactFolders/${encodeURIComponent(id)}`;
        await read(path, { id: `folder ${id}`, name: textIn(f, 'displayName') });
        below.push(`${path}/childFolders`);
      }
    }
    return { cards: [...cards.values()], all, groups: [...groups.values()] };
  }
  async #pages(
    c: Credentials,
    path: string,
    query: Record<string, string | number>,
    most: number,
  ): Promise<{ items: JsonObject[]; all: boolean }> {
    const items: JsonObject[] = [];
    let isWhole = true;
    let page = await this.#client.json(c, path, query);
    for (let n = 1; ; n += 1) {
      const got = pageIn(page, 'value');
      items.push(...got.items);
      isWhole &&= got.isWhole;
      const next = textIn(page, '@odata.nextLink');
      if (next === '') return { items, all: isWhole };
      if (n >= most) return { items, all: false };
      page = await this.#client.json(c, next);
    }
  }
}

const textsIn = (v: Json | undefined): string[] =>
  (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && x !== '') as string[];
/** Numbers as Microsoft gives them: one, a list of them, or none. */
const isNumbers = (v: Json | undefined): boolean =>
  (Array.isArray(v) ? v : [v]).every((x) => x === undefined || x === null || typeof x === 'string');
/** Null: nobody can read it, and nobody may take it for one without an address. */
function cardOf(x: JsonObject): ContactCard | null {
  const id = textIn(x, 'id');
  const emails = recordsIn(x, 'emailAddresses');
  const phones = [x['mobilePhone'], x['businessPhones'], x['homePhones']];
  if (id === '' || emails === null || !phones.every(isNumbers)) return null;
  const firm = textIn(x, 'companyName');
  return {
    ...{ id, name: textIn(x, 'displayName') },
    ...(firm === '' ? {} : { organisation: firm }),
    emails: emails.map((e) => textIn(e, 'address')),
    phones: phones.flatMap(textsIn),
  };
}
