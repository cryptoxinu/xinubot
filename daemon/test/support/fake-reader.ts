import type { Said } from '../../src/vault/reader/ask.ts';
import type { ReaderFault, VaultReader } from '../../src/vault/reader/child.ts';

/** The reader of messages as a test plays it: it notes what it is asked, and answers when the test says so. */
export class FakeReader implements VaultReader {
  readonly asked: Said[] = [];
  wakes = 0;
  stops = 0;
  why: ReaderFault | null = null;
  /** What it says of a message. `null`: it gives no answer, and says why. */
  answer: (said: Said) => string | null | Promise<string | null>;

  constructor(answer: FakeReader['answer'] = () => 'NONE') {
    this.answer = answer;
  }

  wake(): void {
    this.wakes += 1;
  }
  stop(): void {
    this.stops += 1;
  }
  async read(said: Said): Promise<string> {
    this.asked.push(said);
    const answer = await this.answer(said);
    if (answer === null) throw new Error('the reader gave no answer');
    return answer;
  }

  /** From now on it answers nothing until the function that this gives is called with the answer. */
  waits(): (answer: string | null) => void {
    const { promise, resolve } = Promise.withResolvers<string | null>();
    this.answer = () => promise;
    return resolve;
  }
}
