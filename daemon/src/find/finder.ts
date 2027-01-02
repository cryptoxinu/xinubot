import type { Labels } from '@xinu/proto';
import { SPACES, SPACE_NAMES } from '../bots/names.ts';
import { ownerZone } from '../engine/zone.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { grouped } from './groups.ts';
import { askedOf } from './query.ts';
import { BAR, ranked } from './rank.ts';
import { searchAll, sourcesFor } from './sources.ts';
import type { Asked, Asker, FileSource, FindQuery, Group, Looked, PastPick } from './types.ts';

/** One that is worth so much more than the next is shown alone. */
const AHEAD = 2;

export interface FinderParts {
  clock: Clock;
  store: () => Store;
  /** What the owner has chosen in this space before. */
  picks: (a: Asker) => PastPick[];
  failed: (source: string, error: unknown) => void;
  /** An account did not answer this question, so nobody asks it anywhere else in this task (L16). */
  refused?: (a: Asker, account: string, question: string, why: string) => void;
  /** Only a test gives it. */
  sources?: (a: Asker) => FileSource[];
}
export interface FindAnswer {
  asked: Asked;
  /** The best first, and only those that reach the bar. */
  groups: Group[];
  /** The first is far ahead of the others. */
  isClear: boolean;
  looked: Looked[];
  labels: Labels[];
}

/** One search at a time (rule 21): it is small, and ten bots that look at once are ten searches of the disk. */
export class Finder {
  readonly #p: FinderParts;
  #last: Promise<unknown> = Promise.resolve();

  constructor(p: FinderParts) {
    this.#p = p;
  }

  async find(query: FindQuery, a: Asker, signal: AbortSignal, only?: string): Promise<FindAnswer> {
    const asked = askedOf(query, this.#p.store().readTx(ownerZone));
    const before = this.#last;
    const mine = before.then(() => {
      signal.throwIfAborted();
      return this.#find(asked, a, signal, only);
    });
    this.#last = mine.catch(() => undefined);
    return mine;
  }

  async #find(asked: Asked, a: Asker, signal: AbortSignal, only?: string): Promise<FindAnswer> {
    const { clock, failed, picks } = this.#p;
    const sources = (this.#p.sources ?? sourcesFor)(a).filter(
      (s) => only === undefined || s.mac?.id === only,
    );
    const { hits, looked, labels } = await searchAll({ clock, failed }, sources, asked, signal);
    for (const [i, { state }] of looked.entries()) {
      const account = sources[i]?.account;
      if (account !== undefined && state !== 'searched' && state !== 'not_covered')
        this.#p.refused?.(a, account, asked.said.join(' '), state);
    }
    const all = ranked(hits, asked, { now: clock.now(), picks: picks(a) });
    const groups = grouped(all).filter((g) => g.score >= BAR);
    const [first, second] = groups;
    return {
      ...{ asked, groups, labels },
      isClear: first !== undefined && (second === undefined || first.score >= AHEAD * second.score),
      looked: [
        ...looked,
        // Said once, and nothing of what may be there.
        ...SPACES.filter((s) => s !== a.space).map((s) => ({
          ...{ source: 'other_space', label: `Your space ${SPACE_NAMES[s] ?? s}`, found: 0 },
          state: 'other_space' as const,
        })),
      ],
    };
  }
}
