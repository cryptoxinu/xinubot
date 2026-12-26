import { createHash } from 'node:crypto';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Book, ContactCard, ContactsBackend } from '../contacts/types.ts';
import { type DavClient, isOfKind, samePlace, textOfProp } from './client.ts';
import { type Component, componentsIn, lineOf, linesOf, textIn, textsIn } from './lines.ts';
import { type Said, propfind, question, xmlText } from './xml.ts';

// Address books over CardDAV (RFC 6352). They are read and never changed: nothing here can say another method.

const AT_ONCE = 100;
const MOST_CARDS = 20_000;
const BOOKS = propfind(['d:resourcetype', 'd:sync-token', 's:getctag']);
const ENTRIES = propfind(['d:resourcetype', 'd:getetag']);
/** All that is asked for. The notes and the picture of a card are not among it (rule 36). */
const FIELDS = ['VERSION', 'UID', 'KIND', 'X-ADDRESSBOOKSERVER-KIND', 'FN', 'N', 'ORG', 'EMAIL', 'TEL'];
const DATA = `<a:address-data>${FIELDS.map((n) => `<a:prop name="${n}"/>`).join('')}</a:address-data>`;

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
  /** The one of every book together. Null when one of them has none. */
  async stamp(c: Credentials): Promise<string | null> {
    const stamps = (await this.#books(c)).map(({ said, url }) => {
      const own = textOfProp(said, 'getctag') || textOfProp(said, 'sync-token');
      return own === '' ? null : `${url.pathname} ${own}`;
    });
    return stamps.includes(null) ? null : stamps.sort().join('\n');
  }
  async book(c: Credentials): Promise<Book> {
    const [cards, books]: [ContactCard[], { url: URL }[]] = [[], await this.#books(c)];
    let left = MOST_CARDS;
    let all = true;
    for (const { url } of books) {
      const said = await this.#client.said(c, { method: 'PROPFIND', url, depth: 1, body: ENTRIES });
      const inside = said.filter((x) => x.status !== 404 && !isOfKind(x, 'collection'));
      const entries = inside.flatMap((x) => {
        const at = this.#client.at(c, x.href, url.href);
        return samePlace(at.href, url.href, url.href) ? [] : [{ at, isRead: x.props.has('getetag') }];
      });
      // One of which the server says nothing is one that nobody has read.
      if (entries.length > left || entries.some((x) => !x.isRead)) all = false;
      const read = entries
        .filter((x) => x.isRead)
        .map((x) => x.at)
        .slice(0, left);
      left -= read.length;
      for (let n = 0; n < read.length; n += AT_ONCE) {
        const got = await this.#cards(c, url, read.slice(n, n + AT_ONCE));
        cards.push(...got.cards);
        if (!got.all) all = false;
      }
    }
    return { cards, all };
  }

  async #books(c: Credentials): Promise<{ said: Said; url: URL }[]> {
    try {
      return await this.#booksNow(c);
    } catch (e) {
      if (!(e instanceof XinuError && e.code === 'not_found')) throw e;
      this.#client.forget(c);
      return this.#booksNow(c);
    }
  }
  async #booksNow(c: Credentials): Promise<{ said: Said; url: URL }[]> {
    const out = new Map<string, { said: Said; url: URL }>();
    for (const home of (await this.#client.home(c)).homes)
      for (const said of await this.#client.said(c, {
        ...{ method: 'PROPFIND', url: new URL(home), depth: 1, body: BOOKS },
      })) {
        if (!isOfKind(said, 'addressbook')) continue;
        const url = this.#client.at(c, said.href, home);
        out.set(url.pathname, { said, url });
      }
    return [...out.values()];
  }
  async #cards(c: Credentials, url: URL, entries: readonly URL[]): Promise<Book> {
    const hrefs = entries.map((x) => `<d:href>${xmlText(x.pathname)}</d:href>`).join('');
    const said = await this.#client.said(c, {
      ...{ method: 'REPORT', url, depth: 1 },
      body: question('a:addressbook-multiget', `<d:prop><d:getetag/>${DATA}</d:prop>${hrefs}`),
    });
    const out: Book = { cards: [], all: true };
    // Each one that was asked for is either here, or gone since the first question as the server says itself.
    const open = new Set(entries.map((x) => x.pathname));
    for (const x of said)
      try {
        const { pathname } = this.#client.at(c, x.href, url.href);
        const text = x.props.get('address-data')?.text ?? '';
        if (text !== '') out.cards.push(...cardsIn(text, pathname));
        else if (x.status !== 404) continue;
        open.delete(pathname);
      } catch {
        // Whatever is wrong with one entry, it hides no other. It stays among those that nobody has read.
      }
    out.all = open.size === 0;
    return out;
  }
}

/** The people in one entry. A list of people is none, and one without a name and an address tells nothing. */
export function cardsIn(text: string, path: string): ContactCard[] {
  return componentsIn(text)
    .filter((c) => c.name === 'VCARD' && !isList(c))
    .flatMap((c, n) => {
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
      return [{ id, name, ...(organisation === '' ? {} : { organisation }), emails, phones }];
    });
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
