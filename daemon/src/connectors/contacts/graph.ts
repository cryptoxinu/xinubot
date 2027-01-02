import type { Json, JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { PERSONAL_TENANT } from '../../connections/suites/microsoft.ts';
import { GRAPH_CALENDAR } from '../calendar/graph.ts';
import { type ApiReader, type Provider, listIn, pageIn, recordsIn, textIn } from '../shared/api-reader.ts';
import type { Book, BookGroup, ContactCard, ContactsBackend, GroupBook } from './types.ts';
import { BookReading, valuesOn } from './whole.ts';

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
  /** The same reading as for the groups: whoever is in a folder within a folder is in the book as well. */
  async book(c: Credentials): Promise<Book> {
    const { cards, all } = await this.groups(c);
    return { cards, all };
  }
  /**
   * A folder below the first one is a group, and so is a category. The first folder is none, as everybody is in it.
   */
  async groups(c: Credentials): Promise<GroupBook> {
    const reading = new BookReading();
    const groups = new Map<string, BookGroup & { members: Set<string> }>();
    // Of an account of an organisation nobody can ask here with whom the owner shares a folder.
    const ownersAlone = c.claims()?.['tid'] === PERSONAL_TENANT;
    const join = (id: string, name: string, card?: string): void => {
      // A category has no mark of its own here: one that is made anew under the same name looks the same.
      const g = groups.get(id) ?? {
        ...{ id, name, members: new Set<string>(), ownersAlone },
        ...(id.startsWith(CATEGORY) ? { isNameOnly: true as const } : {}),
      };
      groups.set(id, g);
      if (card !== undefined) g.members.add(card);
    };
    const read = async (path: string, folder: { id: string; name: string } | null): Promise<void> => {
      const query = { $select: `${FIELDS},categories`, $top: PAGE };
      const found = await this.#pages(c, `${path}/contacts`, query, MOST_PAGES);
      reading.part(found.all);
      if (folder !== null) join(folder.id, folder.name);
      for (const x of found.items) {
        const card = cardOf(x);
        reading.add(card);
        const of = categoriesIn(x['categories']);
        reading.part(of !== null);
        if (card === null) continue;
        if (folder !== null) join(folder.id, folder.name, card.id);
        for (const name of of ?? []) join(`${CATEGORY}${name}`, name, card.id);
      }
    };
    await read(ME, null);
    const seen = new Set<string>();
    const below = [`${ME}/contactFolders`];
    for (let at = below.shift(); at !== undefined; at = below.shift()) {
      const folders = await this.#pages(c, at, { $select: 'id,displayName', $top: 100 }, 2);
      reading.part(folders.all);
      for (const f of folders.items) {
        const id = textIn(f, 'id');
        reading.part(id !== '');
        if (id === '' || seen.has(id)) continue;
        if (seen.size >= MOST_FOLDERS) return { ...reading.book, all: false, groups: [] };
        seen.add(id);
        const path = `${ME}/contactFolders/${encodeURIComponent(id)}`;
        await read(path, { id: `folder ${id}`, name: textIn(f, 'displayName') });
        below.push(`${path}/childFolders`);
      }
    }
    return { ...reading.book, groups: [...groups.values()] };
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
      const got = pageIn(page, 'value', { next: '@odata.nextLink' });
      items.push(...got.items);
      isWhole &&= got.isWhole;
      if (got.next === '') return { items, all: isWhole };
      if (n >= most) return { items, all: false };
      page = await this.#client.json(c, got.next);
    }
  }
}

const CATEGORY = 'category ';
/** Null: there is something that is no list of names. */
const categoriesIn = (v: Json | undefined): string[] | null =>
  v === undefined || v === null || (Array.isArray(v) && v.every((x) => typeof x === 'string'))
    ? textsIn(v)
    : null;
const textsIn = (v: Json | undefined): string[] =>
  (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && x !== '') as string[];
/** Numbers as Microsoft gives them: one, a list of them, or none. */
const isNumbers = (v: Json | undefined): boolean =>
  (Array.isArray(v) ? v : [v]).every((x) => x === undefined || x === null || typeof x === 'string');
/** Null: nobody can read it, and nobody may take it for one without an address. */
function cardOf(x: JsonObject): ContactCard | null {
  const id = textIn(x, 'id');
  const emails = valuesOn(recordsIn(x, 'emailAddresses'), 'address');
  const phones = [x['mobilePhone'], x['businessPhones'], x['homePhones']];
  if (id === '' || emails === null || !phones.every(isNumbers)) return null;
  const firm = textIn(x, 'companyName');
  return {
    ...{ id, name: textIn(x, 'displayName') },
    ...(firm === '' ? {} : { organisation: firm }),
    emails,
    phones: phones.flatMap(textsIn),
  };
}
