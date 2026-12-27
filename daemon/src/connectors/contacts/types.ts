import type { Credentials } from '../../connections/types.ts';
import type { ContactCard } from '../../memory/people.ts';

export type { ContactCard } from '../../memory/people.ts';

/** A telephone number as somebody wrote it stays so here; the connector gives it its one form. */
export interface Book {
  cards: ContactCard[];
  /** False: there are more than are read. */
  all: boolean;
}
/** A group that the owner has made in an address book. */
export interface BookGroup {
  /** By which its service knows it, so that one that is made anew under the same name is another one. */
  id: string;
  name: string;
  /** The ids of the cards in it. */
  members: ReadonlySet<string>;
  /** Nobody but the owner can put somebody in it, or change the address of whoever is. What a service does not say is no. */
  ownersAlone: boolean;
  /** Its service knows it by its name alone, so nobody can say whether it is the same group later. */
  isNameOnly?: true;
}
export interface GroupBook extends Book {
  groups: BookGroup[];
}
/** One service with an address book. Nothing here can change one, and the notes of a card are never asked for (rule 24). */
export interface ContactsBackend {
  id: 'google' | 'graph' | 'dav';
  /** Whose address book it is. */
  me(c: Credentials): Promise<string>;
  /** How many people are in it. Null: the service does not say. */
  count(c: Credentials): Promise<number | null>;
  book(c: Credentials): Promise<Book>;
  /** The book with its groups. Only what the owner has written themselves is in it. */
  groups(c: Credentials): Promise<GroupBook>;
  /** Changes whenever the book does, or whoever else can write in it. Null: nobody can say. */
  stamp(c: Credentials): Promise<string | null>;
}
export interface ContactsConfig {
  backend: ContactsBackend['id'];
  /** The owner's own address there. */
  address?: string;
}
