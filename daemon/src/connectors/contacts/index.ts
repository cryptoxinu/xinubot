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

interface Held {
  binding: number;
  at: number;
  stamp: string | null;
  cards: ContactCard[];
  all: boolean;
}
export interface Matches {
  cards: ContactCard[];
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
  /** Who is in which group, for the permissions of the owner. */
  readonly groups: AddressGroups;
  /** By the cards of a book that is held, so that none is worked out twice. */
  readonly #refs = new WeakMap<ContactCard[], ReadonlyMap<string, ContactCard>>();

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

  async search(a: Account, query: string, limit: number, o: Under = {}): Promise<Matches> {
    const region = regionOf(this.#p.store().readTx(ownerZone));
    const isIt = matcher(query, region);
    let book = await this.#book(a, FRESH_MS, o);
    if (!book.cards.some(isIt)) book = await this.#book(a, AGAIN_MS, o);
    const { cards, all } = book;
    return {
      ...{
        cards: cards
          .filter(isIt)
          .slice(0, limit)
          .map((x) => this.#told(x, region)),
        all,
      },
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
  #byRef(a: Account, cards: ContactCard[]): ReadonlyMap<string, ContactCard> {
    const known = this.#refs.get(cards) ?? new Map(cards.map((x) => [cardRef(a.id, x.id), x]));
    this.#refs.set(cards, known);
    return known;
  }

  /** The book, not older than this. It is read once for all who ask at the same time in a row. */
  async #book(a: Account, age: number, o: Under): Promise<Held> {
    const now = this.#p.clock.now();
    const binding = o.binding ?? this.#p.store().readTx((r) => bindingIn(r, a));
    const held = this.#held.get(a.id);
    const isTheirs = held !== undefined && held.binding === binding && this.#stands(a.id);
    if (isTheirs && now - held.at < age) return held;
    const next = await this.at(
      a,
      async (b, c) => {
        const stamp = await b.stamp(c);
        if (isTheirs && stamp !== null && stamp === held.stamp) return { ...held, at: now };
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
    return a?.state === 'ok' && !a.paused;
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

/** Every word that is asked for begins a word of the name or the firm, or it is their address or number. */
function matcher(query: string, region: string | null): (card: ContactCard) => boolean {
  const asked = query.trim();
  if (asked.includes('@'))
    return (card) => card.emails.some((e) => e.toLowerCase().includes(asked.toLowerCase()));
  if (/^\+?[\d\s()./-]{5,}$/.test(asked)) {
    const [number, digits] = [phoneIn(asked, region)?.value, asked.replaceAll(/\D/g, '')];
    return (card) =>
      card.phones.some((p) =>
        number === undefined
          ? p.replaceAll(/\D/g, '').endsWith(digits)
          : phoneIn(p, region)?.value === number,
      );
  }
  const words = wordsOf(plain(asked));
  return (card) => {
    const theirs = wordsOf(plain(`${card.name} ${card.organisation ?? ''}`));
    return words.length > 0 && words.every((w) => theirs.some((t) => t.startsWith(w)));
  };
}
