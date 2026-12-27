import type { Attempt } from './attempt.ts';
import { programOf } from './programs.ts';

/** What waits until nobody of this program is under way. `root`: whose access it is about. */
interface Wait {
  program: string;
  root: string;
  go: () => void;
}

/**
 * The sign-ins that have access, or are about to get it, and that no row speaks for yet: from the exchange until it is
 * stored or has come to nothing, so also while they wait for a choice or a signature and while they are being stored.
 * Many services end everything that a person gave to a program when one access of it is ended. So nothing of a program
 * is ended at a service before it is known what becomes of all the others of the same program (CO-29).
 */
export class Sharing {
  readonly #open = new Set<Attempt>();
  /** Of these an access was ended at the service that may have taken theirs along. */
  readonly #doubted = new Set<Attempt>();
  readonly #ending = new Map<string, Set<Promise<void>>>();
  /** What this process gave up, by row. */
  readonly #givenUp = new Map<string, Promise<unknown>>();
  #waits: Wait[] = [];

  enter(attempt: Attempt): void {
    this.#open.add(attempt);
  }
  /** It is known what became of it. What has waited for that goes on. */
  leave(attempt: Attempt): void {
    this.#doubted.delete(attempt);
    if (!this.#open.delete(attempt)) return;
    const free = this.#waits.filter((w) => !this.isShared(w.program, w.root));
    this.#waits = this.#waits.filter((w) => !free.includes(w));
    for (const { go } of free) go();
  }
  /** Whether a sign-in of this row is under way in this process, and has access or is about to get it. */
  holds(root: string): boolean {
    return [...this.#open].some((a) => a.rootId === root);
  }
  /** `but`: the row itself, whose tries wait for each other already. */
  isShared(program: string, but: string): boolean {
    return [...this.#open].some((a) => a.rootId !== but && ofAttempt(a) === program);
  }
  after(program: string, root: string, go: () => void): void {
    this.#waits.push({ program, root, go });
  }
  /** Whether access of this program is still to be ended once this sign-in is settled. */
  isAwaited(attempt: Attempt): boolean {
    const program = ofAttempt(attempt);
    return this.#waits.some((w) => w.program === program && w.root !== attempt.rootId);
  }

  gaveUp(root: string): boolean {
    return this.#givenUp.has(root);
  }
  givesUp(root: string, work: Promise<unknown>): void {
    this.#givenUp.set(root, work);
  }
  /** Waits until this process has done what it can to end the access of a row. False: another process had it. */
  async hasGivenUp(root: string): Promise<boolean> {
    const work = this.#givenUp.get(root);
    if (work === undefined) return false;
    await work;
    return true;
  }
  /** Something of this program is being ended at the service. Whoever is under way with it has to be tried again. */
  async ending(program: string | null, work: () => Promise<void>): Promise<void> {
    if (program === null) return work();
    const run = work();
    const quiet = run.catch(() => undefined);
    const all = this.#ending.get(program) ?? new Set();
    this.#ending.set(program, all.add(quiet));
    try {
      await run;
    } finally {
      all.delete(quiet);
      if (all.size === 0) this.#ending.delete(program);
      for (const a of this.#open) if (ofAttempt(a) === program) this.#doubted.add(a);
    }
  }
  isDoubted(attempt: Attempt): boolean {
    return this.#doubted.has(attempt) || this.#ending.has(ofAttempt(attempt) ?? '');
  }
  /**
   * Whether its access may have ended with another one since it was shown to work. Whoever asks tries it once more, so
   * it is said once.
   */
  async isInDoubt(attempt: Attempt): Promise<boolean> {
    const under = this.#ending.get(ofAttempt(attempt) ?? '');
    if (under !== undefined) await Promise.all(under);
    return this.#doubted.delete(attempt);
  }
}
const ofAttempt = ({ q, client }: Attempt): string | null => programOf(q, client?.id);
