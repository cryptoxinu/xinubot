import type { JsonObject } from '@xinu/proto';
import { appliedOf, headOf } from '../bots/home-log.ts';
import { audienceOfThreads, isSameAudience } from '../engine/automation-visibility.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { type Automation, type AutomationId, automationText } from './automation.ts';
import { inForce, tellIn } from './holds.ts';
import type { Parts } from './parts.ts';
import { findJob } from './registries.ts';
import { isBotThere, isOurs, isWanted } from './right.ts';
import { type Stored, automationsWhere, findAutomation, patchStored } from './rows.ts';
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
  /**
   * For things that a bot has itself, so the name says little without the bot. Puts the one in force that its job makes now.
   * `isAsked`: as in `begin`; without it one that stands still gets the new version and goes on standing. It keeps its
   * thread and what it saved.
   */
  put(
    t: Tx,
    runner: string,
    params: JsonObject,
    o: { isAsked: boolean; bot: string; threadId?: string },
  ): void;
  /** It starts nothing any more, and `put` lets it go on. */
  halt(t: Tx, id: AutomationId): void;
  drop(t: Tx, id: AutomationId): void;
  /** As `why`, of the one of this bot. */
  whyOf(r: Reader, id: AutomationId): string | null;
  /** The owner or a hold keeps it from starting. */
  isStopped(r: Reader, id: AutomationId): boolean;
  /** The talk in which it tells the owner something. One that is private has one of its own device. */
  talkOf(t: Tx, id: AutomationId): string | null;
}
declare module '../host.ts' {
  interface PortMap {
    ownJobs: OwnJobs;
  }
}

const inHome =
  (p: Parts, r: Reader) =>
  (id: AutomationId): Automation | null =>
    inForce(p, r, id);

export class StoredOwnJobs implements OwnJobs {
  readonly #p: Parts;
  readonly #versions: Pick<Versions, 'propose' | 'remove' | 'disable'>;

  constructor(p: Parts, versions: Pick<Versions, 'propose' | 'remove' | 'disable'>) {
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

  put(
    t: Tx,
    runner: string,
    params: JsonObject,
    { isAsked, bot, threadId }: { isAsked: boolean; bot: string; threadId?: string },
  ): void {
    const a = findJob(runner)?.made?.(t, params) ?? null;
    if (a === null || !isWanted(t, a))
      throw new XinuError('conflict', 'nobody has asked for what this would do');
    const id = { bot, slug: a.slug };
    const there = findAutomation(t, id);
    if (there !== null && there.provenance !== 'system')
      throw new XinuError('conflict', `there is another automation with the name ${a.slug}`, {
        slug: a.slug,
      });
    if (there !== null) {
      const now = inForce(this.#p, t, there);
      const isSame = now !== null && automationText(now) === automationText(a);
      const stands = !there.enabled || there.holds.length > 0;
      if (isSame && (!stands || !isAsked)) return;
      if (stands && isAsked) this.#remove(t, there);
    }
    this.#versions.propose(t, a, {
      ...{ bot, by: 'owner', provenance: 'system', isCode: true, labels: NONE, given: [] },
      ...(threadId === undefined ? {} : { threadId }),
    });
    // It keeps its thread, unless others read there than whom it is for now.
    if (there === null || there.threadId === null) return;
    const isTheirs =
      threadId === undefined ||
      isSameAudience(audienceOfThreads(t, [there.threadId]), audienceOfThreads(t, [threadId]));
    patchStored(t, id, { threadId: isTheirs ? there.threadId : threadId });
  }
  halt(t: Tx, id: AutomationId): void {
    if (this.#ofBot(t, id) !== null) this.#versions.disable(t, id, 'disabled');
  }
  drop(t: Tx, id: AutomationId): void {
    const there = this.#ofBot(t, id);
    if (there !== null) this.#remove(t, there);
  }
  whyOf(r: Reader, id: AutomationId): string | null {
    return this.#why(r, this.#ofBot(r, id));
  }
  isStopped(r: Reader, id: AutomationId): boolean {
    const there = this.#ofBot(r, id);
    return there !== null && (!there.enabled || there.holds.length > 0);
  }
  talkOf(t: Tx, id: AutomationId): string | null {
    const there = this.#ofBot(t, id);
    return there === null ? null : tellIn(this.#p, t, there);
  }
  #ofBot(r: Reader, id: AutomationId): Stored | null {
    const there = findAutomation(r, id);
    return there?.provenance === 'system' ? there : null;
  }

  why(r: Reader, slug: string): string | null {
    return this.#why(r, this.#find(r, slug));
  }
  #why(r: Reader, there: Stored | null): string | null {
    if (there === null) return 'Its automation is not there.';
    if (!isOurs(inForce(this.#p, r, there))) return 'Its automation is another one now.';
    // In the transaction that writes its file the disk still has the one before, and that is no change by another hand.
    const files = headOf(r) === appliedOf(r) ? this.#p.files : { read: inHome(this.#p, r) };
    return whyNotNow({ ...this.#p, files }, r, there);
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
