import type { Reader } from '../../engine/rows.ts';
import { filesIn } from '../file-proposals.ts';
import type { HomeRepo } from '../home-repo.ts';
import type { Proposal, ProposalQueue } from '../proposals.ts';

/*
 * A line can bring a note of a file of which another note is here already: the owner has changed that one, this export is
 * the older one, or nobody can tell whether both are of one assistant. Then neither takes the place of the other, the line
 * has no tick, and it says what the other one says.
 */

/** So much of the other note stands on the line. */
const MOST_SHOWN = 200;

interface Other {
  id: string;
  source: string;
  target: string;
  from: string | null;
  isOpen: boolean;
}
export interface BesideParts {
  queue: Pick<ProposalQueue, 'find'>;
  home: () => HomeRepo;
  /** A note without the lines that code has written above it. */
  bodyOf: (text: string) => string;
}

/** The notes that imports have brought into a space, read once for all lines of a page. */
export class Beside {
  readonly #r: Reader;
  readonly #o: BesideParts;
  readonly #spaces = new Map<string, Map<string, Other[]>>();

  constructor(r: Reader, o: BesideParts) {
    this.#r = r;
    this.#o = o;
  }

  /** What the line has to say of another note of the same file, or null. `isDay`: it is a day of a journal. */
  of(p: Proposal, isDay: boolean): string | null {
    const about = p.source as { space?: string; path?: string; from?: string } | null;
    const { space, path, from } = about ?? {};
    if (space === undefined || path === undefined) return null;
    const others = this.#in(space).get(path) ?? [];
    const read = (path: string): string | null => this.#o.home().view(this.#r)?.read(path) ?? null;
    // It takes the place of what is there.
    if (others.some((x) => !x.isOpen && x.target === p.target) && read(p.target) !== null) return null;
    const own = this.#o.bodyOf(filesIn(p)[0]?.text ?? '');
    for (const x of others) {
      // The first of two that wait keeps its tick. A day of another assistant is another day.
      if (x.target === p.target || (x.isOpen && x.id >= p.id)) continue;
      if (isDay && x.from !== (from ?? null)) continue;
      const text = x.isOpen ? this.#waiting(x.id) : read(x.target);
      const other = text === null ? null : this.#o.bodyOf(text);
      if (other === null || other === own) continue;
      return `${x.isOpen ? WAITS : STANDS} and says something else, so this one is not ticked for you: “${shown(other)}”`;
    }
    return null;
  }

  #waiting(id: string): string | null {
    const p = this.#o.queue.find(this.#r, id);
    return p === null ? null : (filesIn(p)[0]?.text ?? null);
  }
  /** By the file that each came from, the last one first. */
  #in(space: string): Map<string, Other[]> {
    const known = this.#spaces.get(space);
    if (known !== undefined) return known;
    const rows = this.#r
      .prepare(
        `SELECT id, target, state, source ->> '$.path' AS path, source ->> '$.from' AS assistant FROM proposals
         WHERE kind = 'memory_file' AND origin = 'imported' AND state IN ('open', 'accepted')
           AND source ->> '$.space' = ? AND source ->> '$.path' IS NOT NULL ORDER BY id DESC`,
      )
      .all([space])
      .map((x): Other => ({
        ...{ id: String(x['id']), source: String(x['path']), target: String(x['target']) },
        ...{ from: x['assistant'] === null ? null : String(x['assistant']), isOpen: x['state'] === 'open' },
      }));
    const all = Map.groupBy(rows, (x) => x.source);
    this.#spaces.set(space, all);
    return all;
  }
}

const STANDS = 'another note of this file is here';
const WAITS = 'another note of this file waits for you';
const shown = (text: string): string => {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length <= MOST_SHOWN
    ? line
    : `${line.slice(0, MOST_SHOWN).replace(/[\uD800-\uDBFF]$/, '')}…`;
};
