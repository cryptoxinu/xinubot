import { findRow } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { cardRef } from '../../memory/people-handles.ts';
import { plain, wordsOf } from '../../voices/normalise.ts';
import { AccountWork, type Under, type WorkParts, accountsOf, bindingIn } from '../shared/account-work.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { AddressGroups } from './groups.ts';
import { phoneIn, regionOf } from './phones.ts';
import type { ContactCard, ContactsBackend, ContactsConfig } from './types.ts';

export type * from './types.ts';

export interface ContactsParts extends WorkParts {
  backends: Readonly<Partial<Record<ContactsBackend['id'], ContactsBackend>>>;
  mask: MaskSecrets;
}
/** So long what was read is used again: a chat asks for several people one after the other. */
const FRESH_MS = 15 * 60_000;
/** Somebody who is not there may have been saved just now, on the telephone. */
const AGAIN_MS = 60_000;

/** So many cards of one search are taken in, whatever is shown of them. */
const MOST_TAKEN = 20;
/** With those who are called the same. Of more nobody could choose, and each is work while the store is held. */
const MOST_OF_BOOK = 50;

interface Held {
  binding: number;
  at: number;
  stamp: string | null;
  cards: ContactCard[];
  all: boolean;
}
/** What a book has for a search, by what was read of it last. */
export interface Matches {
  cards: ContactCard[];
  /** So many more cards match. */
  more: number;
  /** False: the book was not read whole. */
  all: boolean;
  /** Those cards of the whole book that an address was once taken from, by their refs. */
  known: (refs: ReadonlySet<string>) => ReadonlyMap<string, ContactCard>;
}
export const configOf = (a: Pick<Account, 'config'>): ContactsConfig => a.config as unknown as ContactsConfig;

/**
 * The owner's address books, read only. A book is looked through here and not at the service, as each of those finds
 * people by rules of its own. It is held in memory for a while and never written down; only somebody who was asked for
 * becomes a row.
 */
export class ContactsConnector {
  readonly kind = 'contacts';
  readonly #p: ContactsParts;
  readonly #work: AccountWork;
  readonly #held = new Map<string, Held>();
  /** The look at each book that is under way, with those that wait behind it. */
  readonly #looks = new Map<string, Promise<void>>();
  /** Who is in which group, for the permissions of the owner. */
  readonly groups: AddressGroups;
  /** By the cards of a book that is held, so that none is worked out twice. */
  readonly #refs = new WeakMap<ContactCard[], ReadonlyMap<string, ContactCard>>();
  readonly #indexes = new WeakMap<ContactCard[], readonly Indexed[]>();

  constructor(p: ContactsParts) {
    [this.#p, this.#work] = [p, new AccountWork(p)];
    this.groups = new AddressGroups({ ...p, contacts: this });
  }

  accounts(space: string): Account[] {
    return this.#p.store().readTx((r) => accountsOf(r, 'contacts', space).filter((a) => this.#knows(a)));
  }
  #knows(a: Account): boolean {
    return this.#p.backends[configOf(a).backend] !== undefined;
  }
  at<T>(a: Account, work: (b: ContactsBackend, c: Credentials) => Promise<T>, o: Under = {}): Promise<T> {
    const b = this.#p.backends[configOf(a).backend];
    if (b === undefined) throw new Error(`no address book of the kind ${configOf(a).backend}`);
    return this.#work.at(a, (c) => work(b, c), o);
  }

  /** Reads the book, unless it was read just now. What it has for the search is said by `matches`. */
  async look(a: Account, query: string, o: Under = {}): Promise<void> {
    const book = await this.#book(a, FRESH_MS, o);
    if (!this.#index(book.cards).some(matcher(query, this.#region()))) await this.#book(a, AGAIN_MS, o);
  }
  /**
   * In the transaction that takes people in: by the book as it was read last, whoever read it. So a search that waited long
   * for another account never brings back what a later one has seen corrected. `names`: whoever is called so is among them
   * too. Null: this account is that of somebody else by now, or was let go.
   */
  matches(r: Reader, a: Account, query: string, names: ReadonlySet<string> = new Set()): Matches | null {
    const held = this.#held.get(a.id);
    const row = findRow(r, a.id);
    if (held === undefined || row === null || !isOpen(row) || held.binding !== bindingIn(r, row)) return null;
    const region = regionOf(ownerZone(r));
    const { cards, all } = held;
    const index = this.#index(cards);
    const found = index.filter(matcher(query, region));
    // Of two who are called the same both are taken in, or the one would be taken for all there is.
    const called = new Set([...found.slice(0, MOST_TAKEN).map((x) => x.name), ...names]);
    called.delete('');
    const meant = new Set([...found.slice(0, MOST_TAKEN), ...index.filter((x) => called.has(x.name))]);
    const taken = [...meant].slice(0, MOST_OF_BOOK);
    return {
      cards: taken.map((x) => this.#told(x.card, region)),
      ...{ more: new Set([...found, ...meant]).size - taken.length, all },
      known: (refs) => {
        const byRef = this.#byRef(a, cards);
        return new Map(
          [...refs].flatMap((ref) => {
            const card = byRef.get(ref);
            return card === undefined ? [] : [[ref, this.#told(card, region)] as const];
          }),
        );
      },
    };
  }
  #region(): string | null {
    return regionOf(this.#p.store().readTx(ownerZone));
  }
  /** What a search looks at, worked out once for each reading: a book can have ten thousand cards. */
  #index(cards: ContactCard[]): readonly Indexed[] {
    const known = this.#indexes.get(cards) ?? cards.map(indexed);
    this.#indexes.set(cards, known);
    return known;
  }
  #byRef(a: Account, cards: ContactCard[]): ReadonlyMap<string, ContactCard> {
    const known = this.#refs.get(cards) ?? new Map(cards.map((x) => [cardRef(a.id, x.id), x]));
    this.#refs.set(cards, known);
    return known;
  }

  /** The book, not older than this. One look follows the other, so the last one that is kept is the newest. */
  async #book(a: Account, age: number, o: Under): Promise<Held> {
    const before = this.#looks.get(a.id) ?? Promise.resolve();
    const look = before.then(() => this.#bookNow(a, age, o));
    // Whatever came of one, the next one goes on.
    const over = look.then(
      () => undefined,
      () => undefined,
    );
    this.#looks.set(a.id, over);
    try {
      return await look;
    } finally {
      if (this.#looks.get(a.id) === over) this.#looks.delete(a.id);
    }
  }
  async #bookNow(a: Account, age: number, o: Under): Promise<Held> {
    const now = this.#p.clock.now();
    const binding = o.binding ?? this.#p.store().readTx((r) => bindingIn(r, a));
    const held = this.#held.get(a.id);
    const isTheirs = held !== undefined && held.binding === binding && this.#stands(a.id);
    // Of one that was not read whole nothing is taken for longer than need be.
    if (isTheirs && now - held.at < (held.all ? age : Math.min(age, AGAIN_MS))) return held;
    const next = await this.at(
      a,
      async (b, c) => {
        const stamp = await b.stamp(c);
        if (isTheirs && held.all && stamp !== null && stamp === held.stamp) return { ...held, at: now };
        return { binding, at: now, stamp, ...(await b.book(c)) };
      },
      { ...o, binding },
    );
    this.#held.set(a.id, next);
    return next;
  }
  /** A pause or a removal of the account counts for what is held of it too. */
  #stands(id: string): boolean {
    const a = this.#p.store().readTx((r: Reader) => findRow(r, id));
    return a !== null && isOpen(a);
  }
  /** Lets go of what is held, when an account goes or the daemon ends. */
  forget(id?: string): void {
    this.groups.forget(id);
    if (id === undefined) this.#held.clear();
    else this.#held.delete(id);
  }

  #told(card: ContactCard, region: string | null): ContactCard {
    const phones = card.phones.flatMap((p) => phoneIn(p, region)?.value ?? []);
    const { organisation } = card;
    return {
      ...{ id: card.id, name: this.#p.mask(card.name).text, emails: card.emails, phones },
      ...(organisation === undefined ? {} : { organisation: this.#p.mask(organisation).text }),
    };
  }
}

const isOpen = (a: Account): boolean => a.state === 'ok' && !a.paused;
interface Indexed {
  card: ContactCard;
  name: string;
  /** Those of the name and of the firm. */
  words: readonly string[];
}
const indexed = (card: ContactCard): Indexed => ({
  ...{ card, name: plain(card.name).trim() },
  words: wordsOf(plain(`${card.name} ${card.organisation ?? ''}`)),
});
/** Every word that is asked for begins a word of the name or the firm, or it is their address or number. */
function matcher(query: string, region: string | null): (x: Indexed) => boolean {
  const asked = query.trim();
  if (asked.includes('@'))
    return ({ card }) => card.emails.some((e) => e.toLowerCase().includes(asked.toLowerCase()));
  if (/^\+?[\d\s()./-]{5,}$/.test(asked)) {
    const [number, digits] = [phoneIn(asked, region)?.value, asked.replaceAll(/\D/g, '')];
    return ({ card }) =>
      card.phones.some((p) =>
        number === undefined
          ? p.replaceAll(/\D/g, '').endsWith(digits)
          : phoneIn(p, region)?.value === number,
      );
  }
  const words = wordsOf(plain(asked));
  return ({ words: theirs }) => words.length > 0 && words.every((w) => theirs.some((t) => t.startsWith(w)));
}
