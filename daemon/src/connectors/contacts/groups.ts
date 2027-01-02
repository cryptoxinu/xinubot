import { findRow } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import type { ContactGroups, GroupNow, NoGroup } from '../../policy/registries.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { accountsOf, bindingIn } from '../shared/account-work.ts';
import { parseHandle } from '../shared/handles.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import type { ContactsConnector } from './index.ts';
import type { BookGroup, GroupBook } from './types.ts';

/**
 * What was read counts for one minute, from the moment at which the reading began (R-630). That is for the question whether
 * the owner is asked, which can come many times for one message. Right before an act the book is read anew.
 */
export const COUNTS_MS = 60_000;
/** Older than this it is read anew, so that it does not run out between the reading and the act. */
const ANEW_MS = COUNTS_MS / 2;

/** Everything about the groups of one reading that is worked out from the whole book, once. */
interface Worked {
  /** Each card with its addresses in the form in which two are compared. */
  cards: { id: string; name: string; mails: ReadonlySet<string> }[];
  /** On how many cards an address stands. */
  on: ReadonlyMap<string, number>;
  reached: Map<BookGroup, Reached>;
}
type Reached = Pick<GroupNow, 'people' | 'unreached' | 'reached'>;

interface Held {
  binding: number;
  at: number;
  stamp: string | null;
  book: GroupBook;
}
export interface GroupParts {
  clock: Clock;
  store: () => Store;
  contacts: Pick<ContactsConnector, 'at'>;
  mask: MaskSecrets;
}

/** Who is in the groups of the owner's address books, for the permissions that name one. In memory alone. */
export class AddressGroups implements ContactGroups {
  readonly #p: GroupParts;
  readonly #held = new Map<string, Held>();
  readonly #reading = new Map<string, Promise<void>>();
  readonly #worked = new WeakMap<GroupBook, Worked>();

  constructor(p: GroupParts) {
    this.#p = p;
  }

  async read(account: string, { isAnew = false }: { isAnew?: boolean } = {}): Promise<void> {
    const at = this.#p.store().readTx((r) => {
      const book = bookBeside(r, account);
      return book === null ? null : { book, binding: bindingIn(r, book) };
    });
    if (at === null) return;
    const { book, binding } = at;
    if (!isAnew && this.#fresh(book.id, binding, ANEW_MS) !== null) return;
    // Whoever asks meanwhile waits for the same reading, also one that began before somebody gave up on it.
    const key = `${book.id} ${binding}`;
    const before = this.#reading.get(key);
    if (before !== undefined) {
      // Whoever needs one of now waits for its end alone: what is under way after it has begun after they asked.
      if (isAnew) await before.catch(() => undefined);
      else {
        await before;
        // One that took very long says nothing of now.
        if (this.#fresh(book.id, binding, COUNTS_MS) !== null) return;
      }
    }
    const under =
      this.#reading.get(key) ?? this.#look(book, binding).finally(() => this.#reading.delete(key));
    this.#reading.set(key, under);
    await under;
  }
  letGo(account: string): void {
    const book = this.#p.store().readTx((r) => bookBeside(r, account));
    if (book !== null) this.#held.delete(book.id);
  }
  async #look(a: Account, binding: number): Promise<void> {
    const at = this.#p.clock.now();
    const held = this.#held.get(a.id);
    const next = await this.#p.contacts.at(
      a,
      async (b, c): Promise<Held> => {
        const stamp = await b.stamp(c);
        // Of one that was not read whole nothing is taken again, or the server could say for ever that it is the same.
        const isSame = held?.binding === binding && held.book.all && stamp !== null && stamp === held.stamp;
        return { binding, at, stamp, book: isSame ? held.book : await b.groups(c) };
      },
      { binding },
    );
    this.#held.set(a.id, next);
  }
  #fresh(id: string, binding: number, most: number): GroupBook | null {
    const held = this.#held.get(id);
    if (held?.binding !== binding) return null;
    const age = this.#p.clock.now() - held.at;
    // A clock that was set back says nothing of how old it is.
    return age >= 0 && age <= most ? held.book : null;
  }
  forget(id?: string): void {
    if (id === undefined) this.#held.clear();
    else this.#held.delete(id);
  }

  now(r: Reader, account: string, group: string): GroupNow | NoGroup {
    const a = bookBeside(r, account);
    if (a === null) return 'no_book';
    const book = this.#fresh(a.id, bindingIn(r, a), COUNTS_MS);
    if (book?.all !== true) return 'unread';
    const [g, ...more] = book.groups.filter((x) => plain(x.name) === plain(group));
    if (g === undefined || g.id === '') return 'not_there';
    if (more.length > 0) return 'twice';
    if (!g.ownersAlone) return 'not_alone';
    if (g.isNameOnly === true) return 'name_only';
    return { ...this.#reached(book, g), id: g.id, name: g.name.trim(), book: a.id };
  }
  /** An address that stands on two cards says of nobody who is meant, wherever in the book the second one is. */
  #reached(book: GroupBook, g: BookGroup): Reached {
    const worked = this.#worked.get(book) ?? worksOut(book);
    this.#worked.set(book, worked);
    const { cards, on } = worked;
    const known = worked.reached.get(g);
    if (known !== undefined) return known;
    const members = cards.filter((x) => g.members.has(x.id));
    const reached = new Map<string, string>();
    let unreached = 0;
    for (const { name, mails } of members) {
      const theirs = [...mails].filter((m) => on.get(m) === 1);
      if (theirs.length === 0) unreached += 1;
      for (const m of theirs) reached.set(m, this.#p.mask(name).text);
    }
    const now = { people: members.length, unreached, reached };
    worked.reached.set(g, now);
    return now;
  }
}
function worksOut(book: GroupBook): Worked {
  const cards = book.cards.map(({ id, name, emails }) => ({
    ...{ id, name },
    mails: new Set(emails.flatMap((e) => parseHandle('email', e)?.value ?? [])),
  }));
  const on = new Map<string, number>();
  for (const { mails } of cards) for (const m of mails) on.set(m, (on.get(m) ?? 0) + 1);
  return { cards, on, reached: new Map() };
}
const plain = (name: string): string => name.normalize('NFC').trim().toLowerCase();

/**
 * The one address book that belongs to an account: the part of the same connection, or where each is connected by itself, as
 * with iCloud, the one that the owner signed in to with the same address. The book of another account answers for nobody.
 */
export function bookBeside(r: Reader, account: string): Account | null {
  const a = findRow(r, account);
  if (a === null) return null;
  const suite = a.connection?.suite;
  const own = addressOf(a);
  const books = accountsOf(r, 'contacts', a.space).filter((b) =>
    suite === undefined
      ? b.connection?.suite === undefined && own !== null && addressOf(b) === own
      : b.connection?.suite === suite,
  );
  const [book, ...more] = books;
  return book === undefined || more.length > 0 || book.state !== 'ok' || book.paused ? null : book;
}
const addressOf = ({ config }: Account): string | null => {
  const address = config['address'];
  return typeof address === 'string' ? (parseHandle('email', address)?.value ?? null) : null;
};
