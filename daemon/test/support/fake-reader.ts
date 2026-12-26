import type { Said } from '../../src/vault/reader/ask.ts';
import type { Asks, ReaderFault, VaultReader } from '../../src/vault/reader/child.ts';

/** The reader of messages as a test plays it: it notes what it is asked, and answers when the test says so. */
export class FakeReader implements VaultReader {
  readonly asked: Said[] = [];
  wakes = 0;
  stops = 0;
  why: ReaderFault | null = null;
  /** What it says of a message. `null`: it gives no answer, and says why. */
  answer: (said: Said) => string | null | Promise<string | null>;

  #named = '';
  /**
   * How sure it is of one part of a message, when it is asked once more. Of what it has not named it does not know: so
   * much does not take a part away that code has found, and gives no new one.
   */
  sure: (said: Said, piece: string) => number = (_, piece) => (this.#named.includes(piece) ? 1 : 0.1);

  constructor(answer: FakeReader['answer'] = () => 'NONE') {
    this.answer = answer;
  }

  wake(): void {
    this.wakes += 1;
  }
  stop(): void {
    this.stops += 1;
  }
  read<T>(work: (asks: Asks) => Promise<T>): Promise<T> {
    return work({
      find: async (said) => {
        this.asked.push(said);
        const answer = await this.answer(said);
        if (answer === null) throw new Error('the reader gave no answer');
        this.#named = answer;
        return answer;
      },
      check: (said, piece) => Promise.resolve(this.sure(said, piece)),
    });
  }

  /** From now on it answers nothing until the function that this gives is called with the answer. */
  waits(): (answer: string | null) => void {
    const { promise, resolve } = Promise.withResolvers<string | null>();
    this.answer = () => promise;
    return resolve;
  }
}
