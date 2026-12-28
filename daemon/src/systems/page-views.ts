import type { SystemPagePlace, View } from '@xinu/proto';
import { type Audience, audienceOfThreads } from '../engine/automation-visibility.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Visibility } from '../gateway/private.ts';
import type { Tx } from '../store/index.ts';
import type { KeptViews } from '../views/keep.ts';
import type { ViewCards } from '../views/module.ts';
import { readView } from '../views/store.ts';
import { isHeard } from './audience.ts';
import type { PagePlan } from './manifest.ts';
import { findPage } from './page-rows.ts';
import type { Stored, SystemId, Version } from './rows.ts';
import { SYSTEM_VIEW, type ShownPages, pageQuery } from './shown.ts';

interface Standing {
  id: string;
  cardId: string;
  threadId: string;
  page: string;
  isKept: boolean;
  removedAt: number | null;
}
/** The views that show a page of this system, the newest first. */
function viewsOf(r: Reader, { bot, slug }: SystemId): Standing[] {
  return r
    .prepare(
      `SELECT id, card_id, thread_id, body, kept_at, removed_at FROM views
       WHERE bot = ? AND json_type(body, '$.sources') IS NOT NULL AND json_extract(body, '$.ready') = ?
       ORDER BY id DESC`,
    )
    .all([bot, SYSTEM_VIEW])
    .flatMap((x) => {
      const q = pageQuery(JSON.parse(String(x['body'])) as View);
      return q?.system !== slug
        ? []
        : [
            {
              ...{ id: String(x['id']), cardId: String(x['card_id']), threadId: String(x['thread_id']) },
              ...{ page: q.page, isKept: x['kept_at'] !== null },
              removedAt: x['removed_at'] === null ? null : Number(x['removed_at']),
            },
          ];
    });
}

interface Parts {
  shown: ShownPages;
  /** Null while the views are off. A system works without them, and nobody sees its pages. */
  kept: () => Pick<KeptViews, 'keep' | 'remove' | 'restore'> | null;
  cards: () => ViewCards | null;
}

/** The screens of a system come, stay and go with it. Nobody has to keep one by hand (R-417). */
export class PageViews {
  readonly #o: Parts;
  constructor(o: Parts) {
    this.#o = o;
  }

  /** The pages of a draft in the talk where it was tried. */
  show(t: Tx, v: Version, run: { threadId: string; runId: string }): void {
    const cards = this.#o.cards();
    if (cards === null) return;
    const { bot, slug, space, digest } = v;
    const there: Audience = audienceOfThreads(t, [run.threadId]);
    for (const { name } of v.draft.system.pages ?? []) {
      const drawn = this.#o.shown.drawn(
        t,
        { bot, slug, space },
        { system: slug, page: name, digest, draft: true },
        there,
      );
      if (drawn !== null) cards.put(t, { bot, space, ...run, ...drawn });
    }
  }

  /**
   * Each page of what is in force now has its place beside its bot, unless the owner has taken it away. A view in a talk
   * that hears no more of the system loses its place.
   */
  keepNew(t: Tx, s: Stored, pages: readonly PagePlan[]): void {
    const kept = this.#o.kept();
    if (kept === null) return;
    const hears = (x: Standing): boolean => isHeard(t, audienceOfThreads(t, [x.threadId]), s);
    const [all, lost] = [viewsOf(t, s).filter(hears), viewsOf(t, s).filter((x) => !hears(x))];
    this.#takeAway(t, lost);
    for (const { name } of pages) {
      const own = all.filter((x) => x.page === name);
      const view = own.some((x) => x.isKept) ? null : readView(t, own[0]?.id ?? '');
      if (view === null) continue;
      try {
        kept.keep(t, view);
      } catch (e) {
        // The bot has as many as it can hold. The page is still in the talk and on the screen of its system.
        if (!(e instanceof XinuError) || e.code !== 'conflict') throw e;
      }
    }
  }

  hide(t: Tx, id: SystemId): void {
    this.#takeAway(t, viewsOf(t, id));
  }
  #takeAway(t: Tx, those: readonly Standing[]): void {
    for (const x of those) {
      const view = x.isKept ? readView(t, x.id) : null;
      if (view !== null) this.#o.kept()?.remove(t, view);
    }
  }

  /** Those that went with the system, and none that the owner had taken away before. */
  bringBack(t: Tx, id: SystemId, since: number): void {
    for (const x of viewsOf(t, id))
      if (x.isKept && x.removedAt !== null && x.removedAt >= since)
        try {
          this.#o.kept()?.restore(t, x.id);
        } catch (e) {
          if (!(e instanceof XinuError) || (e.code !== 'conflict' && e.code !== 'not_found')) throw e;
        }
  }

  /** Where an app finds each page. A view in a talk that is private to another device is not there for this one. */
  places(r: Reader, s: Stored, pages: readonly PagePlan[], seen?: Visibility): SystemPagePlace[] {
    const all = viewsOf(r, s).filter((x) => seen?.thread(x.threadId) !== false);
    return pages.map(({ name, title, step }) => {
      const own = all.filter((x) => x.page === name);
      // The one beside the bot goes before the newer card of a draft: the page stays the same screen.
      const stands = own.filter((x) => x.removedAt === null);
      const view = stands.find((x) => x.isKept) ?? stands[0] ?? own.find((x) => x.isKept);
      const row = findPage(r, s, s.digest, name);
      return {
        ...{ name, title, step },
        ...(view === undefined ? {} : { viewId: view.id }),
        ...(view?.removedAt == null ? {} : { removed: true }),
        ...(row === null ? {} : { writtenAt: row.createdAt }),
      };
    });
  }
}
