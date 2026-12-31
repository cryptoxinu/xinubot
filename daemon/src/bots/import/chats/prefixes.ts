import type { Reader } from '../../../engine/rows.ts';
import type { Span } from './gone.ts';
import type { OldMessage } from './recognise.ts';

interface Node<B> {
  next: Map<string, Node<B>>;
  ends: B[];
}

const node = <B>(): Node<B> => ({ next: new Map(), ends: [] });
const step = (who: unknown, text: unknown, at: unknown): string => JSON.stringify([who, text, at]);

/** Index the pending prefixes once. Walk only the matching edges for a saved answer.
 * A blank with no verified original can fan out, so bound both visits and row reads.
 * An exhausted search must leave unverified answers out, never give them new keys. */
export class Prefixes<B extends { said: readonly OldMessage[] }> {
  readonly #root = node<B>();
  #longest = 0;
  #room = 0;

  constructor(pending: B[], saved: number) {
    this.#room = 8 * saved;
    for (const b of pending) {
      const { said } = b;
      this.#longest = Math.max(this.#longest, said.length);
      this.#room += 8 * said.length;
      let here = this.#root;
      for (const m of said) {
        const id = step(m.who, m.text, m.at);
        const child = here.next.get(id) ?? node<B>();
        here.next.set(id, child);
        here = child;
      }
      here.ends.push(b);
    }
  }

  match(
    r: Reader,
    key: string,
    count: number,
    gone: readonly Span[],
    original: readonly OldMessage[] | undefined,
    take: (b: B, lastBlank: number | undefined) => void,
  ): boolean {
    const end = Math.min(this.#longest, count - 1);
    if (end <= 0) return true;
    if ((this.#room -= end) < 0) return false;
    const rows = original
      ? []
      : r
          .prepare(
            'SELECT position, speaker, text, said_at FROM imported_chats WHERE chat = ? AND position < ? ORDER BY position',
          )
          .all([key, end]);
    let active = [this.#root];
    let row = 0;
    let span = 0;
    let lastBlank: number | undefined;
    for (let n = 0; n < end && active.length > 0; n++) {
      const next: Node<B>[] = [];
      const known = original?.[n];
      const kept = rows[row]?.['position'] === n ? rows[row++] : undefined;
      while ((gone[span]?.to ?? Infinity) < n) span++;
      const blank = (gone[span]?.from ?? Infinity) <= n;
      if (blank) lastBlank = n;
      const ids: string[] = [];
      if (known) ids.push(step(known.who, known.text, known.at));
      else if (!blank) {
        if (!kept) break;
        ids.push(step(kept['speaker'], kept['text'], null));
        if (kept['said_at'] !== null) ids.push(step(kept['speaker'], kept['text'], kept['said_at']));
      }
      for (const here of active) {
        const children = ids.length ? ids.map((id) => here.next.get(id)) : here.next.values();
        for (const child of children) {
          if (!child) continue;
          if ((this.#room -= 1 + child.ends.length) < 0) return false;
          for (const b of child.ends) take(b, lastBlank);
          if (child.next.size > 0) next.push(child);
        }
      }
      active = next;
    }
    return true;
  }
}
