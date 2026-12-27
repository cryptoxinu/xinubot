import { createHash } from 'node:crypto';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Book, BookGroup, ContactCard, ContactsBackend, GroupBook } from '../contacts/types.ts';
import { BookReading } from '../contacts/whole.ts';
import { type DavClient, isOfKind, readersOf, samePlace, textOfProp } from './client.ts';
import { type Component, componentsIn, lineOf, linesOf, textIn, textsIn } from './lines.ts';
import { type Said, childIn, childrenIn, propfind, question, xmlText } from './xml.ts';

// Address books over CardDAV (RFC 6352). They are read and never changed: nothing here can say another method.

const AT_ONCE = 100;
const MOST_CARDS = 20_000;
const BOOKS = propfind([
  ...['d:resourcetype', 'd:sync-token', 's:getctag', 'd:owner', 'o:owner-principal'],
  ...['d:current-user-privilege-set', 'd:share-access', 'd:invite', 's:invite', 'o:invite'],
]);
const ENTRIES = propfind(['d:resourcetype', 'd:getetag']);
/** All that is asked for. The notes and the picture of a card are not among it (rule 36). */
const FIELDS = ['VERSION', 'UID', 'KIND', 'X-ADDRESSBOOKSERVER-KIND', 'FN', 'N', 'ORG', 'EMAIL', 'TEL'];
/** What says who is in a group: a list of its own, as Apple has it, or a word on each card. */
const OF_GROUPS = ['MEMBER', 'X-ADDRESSBOOKSERVER-MEMBER', 'CATEGORIES'];
const dataOf = (fields: readonly string[]): string =>
  `<a:address-data>${fields.map((n) => `<a:prop name="${n}"/>`).join('')}</a:address-data>`;
/** Nobody can share an address book there, so that it says nothing of it. */
const SHARES_NONE = /(?:^|\.)icloud\.com$/;

/** One address book, and what is known of who can write in it. */
interface Place {
  said: Said;
  url: URL;
  ownersAlone: boolean;
}

interface Discovery {
  places: Place[];
  all: boolean;
}

export class DavContacts implements ContactsBackend {
  readonly id = 'dav';
  readonly #client: DavClient;

  constructor(client: DavClient) {
    this.#client = client;
  }

  me(c: Credentials): Promise<string> {
    return Promise.resolve(this.#client.entered(c).user);
  }
  async count(c: Credentials): Promise<number | null> {
    const { cards, all } = await this.book(c);
    return all ? cards.length : null;
  }
  /** The one of every book together. Null when one of them has none. A book that is shared is not changed by that. */
  async stamp(c: Credentials): Promise<string | null> {
    const { places, all } = await this.#books(c);
    if (!all) return null;
    const stamps = places.map(({ said, url, ownersAlone }) => {
      const own = textOfProp(said, 'getctag') || textOfProp(said, 'sync-token');
      return own === '' ? null : `${url.pathname} ${own} ${String(ownersAlone)}`;
    });
    return stamps.includes(null) ? null : stamps.sort().join('\n');
  }
  async book(c: Credentials): Promise<Book> {
    return (await this.#read(c, FIELDS)).book;
  }
  /** A group holds cards of its own book alone: in another one somebody else may change whom a card means. */
  async groups(c: Credentials): Promise<GroupBook> {
    const { read, book } = await this.#read(c, [...FIELDS, ...OF_GROUPS]);
    return { ...book, groups: read.flatMap(({ place, entries }) => groupsIn(entries, place)) };
  }
  async #read(
    c: Credentials,
    fields: readonly string[],
  ): Promise<{ read: { place: Place; entries: Entry[] }[]; book: Book }> {
    const out: { place: Place; entries: Entry[] }[] = [];
    const reading = new BookReading();
    let left = MOST_CARDS;
    const { places, all } = await this.#books(c);
    reading.part(all);
    for (const place of places) {
      const { url } = place;
      const inIt: Entry[] = [];
      out.push({ place, entries: inIt });
      const said = await this.#client.said(c, { method: 'PROPFIND', url, depth: 1, body: ENTRIES });
      const inside = said.filter((x) => x.status !== 404 && !isOfKind(x, 'collection'));
      const entries = inside.flatMap((x) => {
        const at = this.#client.at(c, x.href, url.href);
        return samePlace(at.href, url.href, url.href) ? [] : [{ at, isRead: x.props.has('getetag') }];
      });
      // One of which the server says nothing is one that nobody has read.
      reading.part(entries.length <= left && entries.every((x) => x.isRead));
      const read = entries
        .filter((x) => x.isRead)
        .map((x) => x.at)
        .slice(0, left);
      left -= read.length;
      for (let n = 0; n < read.length; n += AT_ONCE) {
        const got = await this.#entries(c, url, read.slice(n, n + AT_ONCE), fields);
        inIt.push(...got.entries);
        reading.part(got.all);
      }
      for (const { card } of inIt) if (card !== undefined) reading.add(card);
    }
    return { read: out, book: reading.book };
  }

  async #books(c: Credentials): Promise<Discovery> {
    try {
      return await this.#booksNow(c);
    } catch (e) {
      if (!(e instanceof XinuError && e.code === 'not_found')) throw e;
      this.#client.forget(c);
      return this.#booksNow(c);
    }
  }
  async #booksNow(c: Credentials): Promise<Discovery> {
    const out = new Map<string, Place>();
    let all = true;
    const { homes, principal } = await this.#client.home(c);
    for (const home of homes)
      for (const said of await this.#client.said(c, {
        ...{ method: 'PROPFIND', url: new URL(home), depth: 1, body: BOOKS },
      })) {
        if (said.status === 404) continue;
        // A sibling whose kind we cannot read may be another book with a group of the same name.
        if (said.status !== 200 || !said.props.has('resourcetype')) {
          all = false;
          continue;
        }
        if (!isOfKind(said, 'addressbook')) continue;
        const url = this.#client.at(c, said.href, home);
        const { audience } = readersOf(said, principal, url.href);
        const isKnown = audience === 'own' || (audience === 'unknown' && SHARES_NONE.test(url.hostname));
        out.set(url.pathname, { said, url, ownersAlone: isKnown && mayWrite(said) });
      }
    return { places: [...out.values()], all };
  }
  async #entries(
    c: Credentials,
    url: URL,
    entries: readonly URL[],
    fields: readonly string[],
  ): Promise<{ entries: Entry[]; all: boolean }> {
    const hrefs = entries.map((x) => `<d:href>${xmlText(x.pathname)}</d:href>`).join('');
    const said = await this.#client.said(c, {
      ...{ method: 'REPORT', url, depth: 1 },
      body: question('a:addressbook-multiget', `<d:prop><d:getetag/>${dataOf(fields)}</d:prop>${hrefs}`),
    });
    const out: { entries: Entry[]; all: boolean } = { entries: [], all: true };
    // Each one that was asked for is either here, or gone since the first question as the server says itself.
    const open = new Set(entries.map((x) => x.pathname));
    for (const x of said)
      try {
        const { pathname } = this.#client.at(c, x.href, url.href);
        const text = x.props.get('address-data')?.text ?? '';
        if (text !== '') out.entries.push(...entriesIn(text, pathname));
        else if (x.status !== 404) continue;
        open.delete(pathname);
      } catch {
        // Whatever is wrong with one entry, it hides no other. It stays among those that nobody has read.
      }
    out.all = open.size === 0;
    return out;
  }
}

/** A book that a server keeps by itself, of whomever the owner wrote to, is one that the owner cannot write in. */
function mayWrite(x: Said): boolean {
  const set = x.props.get('current-user-privilege-set');
  if (set === undefined) return true;
  return childrenIn(set, 'privilege').some((p) =>
    ['write', 'write-content', 'all'].some((n) => childIn(p, n)),
  );
}

/** One card of a book: somebody, or a list of others. */
interface Entry {
  uid: string;
  card?: ContactCard;
  /** The words on it, each of which is a group. */
  words: string[];
  list?: { name: string; members: string[] };
}
const plainUid = (s: string): string =>
  s
    .trim()
    .replace(/^urn:uuid:/i, '')
    .toLowerCase();

function entriesIn(text: string, path: string): Entry[] {
  const all = componentsIn(text).filter((c) => c.name === 'VCARD');
  // The server gave something under this name, and nobody is in it who could be read.
  if (all.length === 0) throw new XinuError('unsupported', 'an entry of the address book has no card in it');
  const said = (c: Component, name: string): string => textIn(lineOf(c, name)?.value ?? '').trim();
  const cards = cardsOf(
    all.filter((c) => !isList(c)),
    path,
  );
  return all.flatMap((c): Entry[] => {
    const uid = plainUid(said(c, 'UID'));
    if (isList(c)) {
      const members = ['MEMBER', 'X-ADDRESSBOOKSERVER-MEMBER']
        .flatMap((n) => linesOf(c, n))
        .map((l) => plainUid(textIn(l.value)));
      return [{ uid, words: [], list: { name: nameOf(c), members } }];
    }
    const card = cards.get(c);
    const words = linesOf(c, 'CATEGORIES').flatMap((l) => textsIn(l.value, ',').map((w) => w.trim()));
    return card === undefined ? [] : [{ uid, card, words: [...new Set(words)].filter((w) => w !== '') }];
  });
}
/** Two cards with one mark of their own are nobody: a list that names it could mean either. */
function groupsIn(entries: readonly Entry[], { url, ownersAlone }: Place): BookGroup[] {
  const people = new Map<string, string | null>();
  for (const { uid, card } of entries)
    if (card !== undefined && uid !== '') people.set(uid, people.has(uid) ? null : card.id);
  const words = new Map<string, Set<string>>();
  for (const { card, words: on } of entries)
    for (const w of on) if (card !== undefined) words.set(w, (words.get(w) ?? new Set()).add(card.id));
  const lists = entries.flatMap(({ uid, list }) => (list === undefined ? [] : [{ uid, ...list }]));
  return [
    ...lists.map(({ uid, name, members }) => ({
      // One without a mark of its own cannot be known again.
      ...{ id: uid === '' ? '' : `list ${url.pathname} ${uid}`, name, ownersAlone },
      members: new Set(members.flatMap((m) => people.get(m) ?? [])),
    })),
    ...[...words].map(([name, members]) => ({
      ...{ id: `word ${url.pathname} ${name}`, name, members, ownersAlone, isNameOnly: true as const },
    })),
  ];
}

/** The people in one entry. A list of people is none, and one without a name and an address tells nothing. */
function cardsOf(all: readonly Component[], path: string): Map<Component, ContactCard> {
  return new Map(
    all.flatMap((c, n): [Component, ContactCard][] => {
      const values = (name: string, before: RegExp): string[] =>
        linesOf(c, name)
          .map((l) => textIn(l.value).trim().replace(before, ''))
          .filter((v) => v !== '');
      const organisation = textsIn(lineOf(c, 'ORG')?.value ?? '', ';')[0]?.trim() ?? '';
      const emails = values('EMAIL', /^mailto:/i);
      const phones = values('TEL', /^tel:/i).map((p) => p.replace(/;.*$/, ''));
      const name = nameOf(c) || organisation;
      if (name === '' && emails.length + phones.length === 0) return [];
      const id = createHash('sha256').update(`${path} ${n}`).digest('hex').slice(0, 24);
      return [[c, { id, name, ...(organisation === '' ? {} : { organisation }), emails, phones }]];
    }),
  );
}
const isList = (c: Component): boolean =>
  ['KIND', 'X-ADDRESSBOOKSERVER-KIND'].some((n) => lineOf(c, n)?.value.trim().toLowerCase() === 'group');
function nameOf(c: Component): string {
  const full = textIn(lineOf(c, 'FN')?.value ?? '').trim();
  if (full !== '') return full;
  // The family name stands first there.
  const [family = '', given = '', more = ''] = textsIn(lineOf(c, 'N')?.value ?? '', ';');
  return [given, more, family]
    .map((x) => x.trim())
    .filter((x) => x !== '')
    .join(' ');
}
