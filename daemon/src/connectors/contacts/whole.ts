import type { JsonObject } from '@xinu/proto';
import type { Book, ContactCard } from './types.ts';

// Whether an address book was read whole, and each card in it (R-633). One place for every service. What was read in part can
// find somebody. It never says that an address is gone, that a group is empty, or that an address stands on one card alone.

/**
 * The texts of one kind on a card, such as its addresses. Null: one of them is there and cannot be read, so nobody may take
 * the others for all there are. An empty one is a clear answer, for the owner has left the field empty.
 */
export function valuesOn(records: readonly JsonObject[] | null, key: string): string[] | null {
  const values = (records ?? [null]).map((x) => x?.[key]);
  return values.every((v) => typeof v === 'string') ? values.filter((v) => v !== '') : null;
}

/** A book while it is read, part after part. */
export class BookReading {
  readonly #cards = new Map<string, ContactCard>();
  #isWhole = true;

  /** One more part, which is all of it or not. */
  part(isWhole: boolean): void {
    this.#isWhole &&= isWhole;
  }
  /** One more card. Null: it is there, and nobody can read it. */
  add(card: ContactCard | null): void {
    if (card === null) this.#isWhole = false;
    else this.#cards.set(card.id, card);
  }
  get book(): Book {
    return { cards: [...this.#cards.values()], all: this.#isWhole };
  }
}
