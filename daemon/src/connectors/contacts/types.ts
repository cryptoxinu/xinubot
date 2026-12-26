import type { Credentials } from '../../connections/types.ts';
import type { ContactCard } from '../../memory/people.ts';

export type { ContactCard } from '../../memory/people.ts';

/** A telephone number as somebody wrote it stays so here; the connector gives it its one form. */
export interface Book {
  cards: ContactCard[];
  /** False: there are more than are read. */
  all: boolean;
}
/** One service with an address book. Nothing here can change one, and the notes of a card are never asked for (rule 24). */
export interface ContactsBackend {
  id: 'google' | 'graph' | 'dav';
  /** Whose address book it is. */
  me(c: Credentials): Promise<string>;
  /** How many people are in it. Null: the service does not say. */
  count(c: Credentials): Promise<number | null>;
  book(c: Credentials): Promise<Book>;
  /** Changes whenever the book does. Null: nobody can say. */
  stamp(c: Credentials): Promise<string | null>;
}
export interface ContactsConfig {
  backend: ContactsBackend['id'];
  /** The owner's own address there. */
  address?: string;
}
