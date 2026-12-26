import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { inForce } from './holds.ts';
import type { Parts } from './parts.ts';
import { findJob } from './registries.ts';
import { isBotThere, isOurs, isWanted } from './right.ts';
import { type Stored, automationsWhere } from './rows.ts';
import type { Versions } from './versions.ts';
import { whyNotNow } from './view.ts';

/**
 * Automations that only code makes, each for one thing that the owner has asked for elsewhere, such as a tracker that
 * follows a sheet (R-594, point 10). They come and go with that thing. The owner sees them in the list, and can pause them
 * and switch them off there.
 */
export interface OwnJobs {
  /**
   * There is one for this thing, as its job makes it. `isAsked`: the owner says now that it is to go on, so whatever they
   * or a restore had stopped is over. Without that nothing starts again.
   */
  begin(
    t: Tx,
    runner: string,
    params: JsonObject,
    o: { isAsked: boolean; bot?: string; threadId?: string },
  ): void;
  end(t: Tx, slug: string): void;
  /** Why it does nothing now, in words for the owner. Null: it goes. */
  why(r: Reader, slug: string): string | null;
  /** Those that there are with this job. */
  slugs(r: Reader, runner: string): string[];
}
declare module '../host.ts' {
  interface PortMap {
    ownJobs: OwnJobs;
  }
}

export class StoredOwnJobs implements OwnJobs {
  readonly #p: Parts;
  readonly #versions: Pick<Versions, 'propose' | 'remove'>;

  constructor(p: Parts, versions: Pick<Versions, 'propose' | 'remove'>) {
    this.#p = p;
    this.#versions = versions;
  }

  begin(
    t: Tx,
    runner: string,
    params: JsonObject,
    { isAsked, bot, threadId }: { isAsked: boolean; bot?: string; threadId?: string },
  ): void {
    const a = findJob(runner)?.made?.(t, params) ?? null;
    if (a === null || !isWanted(t, a))
      throw new XinuError('conflict', 'nobody has asked for what this would do');
    const there = this.#find(t, a.slug);
    if (there !== null) {
      const goes = this.why(t, a.slug) === null;
      const isStopped = !there.enabled || there.holds.length > 0;
      if (goes || (!isAsked && (isStopped || isBotThere(this.#p, t, there)))) return;
      this.#remove(t, there);
    }
    const { space } = a.delivery;
    const all = this.#p
      .roster()
      .list(t)
      .map((b) => b.slug);
    const own = [...(bot === undefined ? [] : [bot]), ...all].find((slug) =>
      isBotThere(this.#p, t, { bot: slug, space }),
    );
    if (own === undefined) throw new XinuError('not_found', 'no bot is at work in this space');
    this.#versions.propose(t, a, {
      ...{ bot: own, by: 'owner', provenance: 'system', isCode: true, labels: NONE, given: [] },
      ...(threadId === undefined ? {} : { threadId }),
    });
  }

  end(t: Tx, slug: string): void {
    const there = this.#find(t, slug);
    if (there !== null) this.#remove(t, there);
  }

  why(r: Reader, slug: string): string | null {
    const there = this.#find(r, slug);
    if (there === null) return 'Its automation is not there.';
    return isOurs(inForce(this.#p, r, there))
      ? whyNotNow(this.#p, r, there)
      : 'Its automation is another one now.';
  }

  slugs(r: Reader, runner: string): string[] {
    return automationsWhere(r, "provenance = 'system'").flatMap((s) =>
      inForce(this.#p, r, s)?.job?.runner === runner ? [s.slug] : [],
    );
  }

  /** The one that code has put in force. A file that somebody laid beside it under the same name was never approved. */
  #find(r: Reader, slug: string): Stored | null {
    const all = automationsWhere(r, "slug = ? AND provenance = 'system' AND approved_version IS NOT NULL", [
      slug,
    ]);
    return all.find((s) => isOurs(inForce(this.#p, r, s))) ?? all[0] ?? null;
  }
  #remove(t: Tx, s: Stored): void {
    this.#versions.remove(t, s, { bot: s.bot, by: 'owner', labels: NONE });
  }
}
