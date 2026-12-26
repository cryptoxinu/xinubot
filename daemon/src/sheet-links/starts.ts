import { sha256Hex } from '@xinu/proto/signing';
import type { JsonObject } from '@xinu/proto';
import { type Reader, meta } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Automation } from '../scheduler/automation.ts';
import type { OwnJobs } from '../scheduler/own-jobs.ts';
import type { JobParts } from '../scheduler/registries.ts';
import type { Store, Tx } from '../store/index.ts';
import { type Link, fileOf, linkOf, linksIn, nameOf } from './link.ts';
import { isOpen, resolve, tell } from './notices.ts';

/** The job of the automation of a link, and the source that starts it. */
export const FOLLOW = 'follow_sheet';
export const SOURCE = 'sheet';
/** The card that says why a link stands still with its automation. */
export const STANDS = 'sheet_stands';

type Place = Pick<Link, 'space' | 'collection'>;
const idOf = ({ space, collection }: Place): string => `${space}/${collection}`;
/** The link that an automation names: by its id, and never by its file. */
export function linkIn({ link }: JsonObject): Place | null {
  const [space, collection, ...more] = typeof link === 'string' ? link.split('/') : [];
  return space === undefined || collection === undefined || more.length > 0 ? null : { space, collection };
}
export function linkNamed(r: Reader, params: JsonObject): Link | null {
  const at = linkIn(params);
  return at === null ? null : linkOf(r, at.space, at.collection);
}
export const isFollowed = (link: Link | null): link is Link & { state: 'on' | 'held' } =>
  link?.state === 'on' || link?.state === 'held';
const slugOf = (at: Place): string => `sheet-${sha256Hex(idOf(at)).slice(0, 12)}`;

/** The one automation of a link. What a file of it holds has to be this, or it does not run. */
export function automationOf(at: Place): Automation {
  const params = { link: idOf(at) };
  return {
    ...{ name: `${nameOf(at.collection)} follows its sheet`.slice(0, 80), slug: slugOf(at) },
    job: { runner: FOLLOW, params },
    trigger: {
      ...{ kind: 'event_source', source: { type: 'registered', name: SOURCE, params } },
      ...{ extract: { type: 'text' }, state: 'changed', cooldown: 0 },
    },
    delivery: { space: at.space, notify: 'log' },
    ...{ tools: [], budget: { perRunMicro: 0, perDayMicro: 0 }, model: 'background' },
    ...{ missed: 'run_once', priority: 'normal', provenance: 'system' },
  };
}
export const followParts: JobParts = {
  made(r, params) {
    const link = linkNamed(r, params);
    return isFollowed(link) && link.askedBy !== null ? automationOf(link) : null;
  },
  describe: (params) => {
    const at = linkIn(params);
    const name = at === null ? 'a tracker' : nameOf(at.collection);
    return [{ text: 'Keeps ' }, { name }, { text: ' in step with the sheet that it follows.' }];
  },
};

const cardKey = (at: Place): string => `${STANDS}:${idOf(at)}`;
interface Told {
  card: string;
  why: string;
}

/** What starts the steps of each link: an automation of its own, that comes and goes with it (R-594, points 9 to 11). */
export class Starts {
  readonly #p: { store: () => Store; clock: Clock; jobs: () => OwnJobs; log: (error: unknown) => void };
  constructor(p: { store: () => Store; clock: Clock; jobs: () => OwnJobs; log: (error: unknown) => void }) {
    this.#p = p;
  }

  /** The owner has said that it is to follow, now or once more. */
  begin(t: Tx, link: Link): void {
    this.#begin(t, link, true);
    this.#say(t, link);
  }
  #begin(t: Tx, link: Link, isAsked: boolean): void {
    // The bot whose run, or in whose chat, the owner asked for it.
    const row = t
      .prepare('SELECT bot FROM runs WHERE id = ?1 UNION ALL SELECT bot FROM threads WHERE id = ?2 LIMIT 1')
      .get([link.askedBy, link.threadId]);
    this.#p.jobs().begin(
      t,
      FOLLOW,
      { link: idOf(link) },
      {
        isAsked,
        ...(row === undefined ? {} : { bot: String(row['bot']) }),
        ...(link.threadId === null ? {} : { threadId: link.threadId }),
      },
    );
  }
  end(t: Tx, at: Place): void {
    this.#p.jobs().end(t, slugOf(at));
    this.#forget(t, cardKey(at));
  }
  /** Why its automation does nothing now. Null: it goes. */
  why(r: Reader, at: Place): string | null {
    return this.#p.jobs().why(r, slugOf(at));
  }

  /**
   * After a start, and after whatever may have changed one of them: each link has its automation, none is there without its
   * link, and the owner knows which stand still. Each in a transaction of its own, so a crash leaves the rest for the next.
   */
  settle(): void {
    const store = this.#p.store();
    const [links, slugs, cards] = store.readTx((r) => [
      linksIn(r, 'on', 'held'),
      this.#p.jobs().slugs(r, FOLLOW),
      r
        .prepare('SELECT key FROM meta WHERE substr(key, 1, ?) = ?')
        .all([STANDS.length + 1, `${STANDS}:`])
        .map((x) => String(x['key'])),
    ]);
    const each = (fn: (t: Tx) => void): void => {
      try {
        store.tx(fn);
      } catch (e) {
        this.#p.log(e);
      }
    };
    const isNow = (t: Tx, x: Place): Link | null => {
      const link = linkOf(t, x.space, x.collection);
      return isFollowed(link) ? link : null;
    };
    for (const x of links)
      each((t) => {
        const link = isNow(t, x);
        if (link === null) return;
        let missing: XinuError | null = null;
        try {
          t.savepoint(() => this.#begin(t, link, false));
        } catch (e) {
          // Such as no bot at work there. The card says that it stands still.
          if (!(e instanceof XinuError)) throw e;
          missing = e;
        }
        if (this.#say(t, link) && missing !== null) this.#p.log(missing);
      });
    const wanted = new Set(links.map(slugOf));
    for (const slug of slugs.filter((s) => !wanted.has(s))) each((t) => this.#p.jobs().end(t, slug));
    const keys = new Set(links.map(cardKey));
    for (const key of cards.filter((k) => !keys.has(k))) each((t) => this.#forget(t, key));
  }

  /** One card for each link that stands still, with one tap to go on. It is gone when the link goes on. True: it is news. */
  #say(t: Tx, link: Link): boolean {
    const key = cardKey(link);
    const why = this.why(t, link);
    if (why === null) {
      this.#forget(t, key);
      return false;
    }
    const told = toldIn(t, key);
    if (told?.why === why) return false;
    const text = `${nameOf(link.collection)} does not follow ${fileOf(link)} for now. ${why}`;
    const body = { code: STANDS, text, actions: ['go_on' as const, 'unfollow' as const] };
    let card = told?.card ?? null;
    if (card !== null && isOpen(t, card)) t.updateCard(card, { body });
    else card = tell(t, link, body);
    if (card === null) return false;
    t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run([key, JSON.stringify({ card, why } satisfies Told), this.#p.clock.now()]);
    return true;
  }
  #forget(t: Tx, key: string): void {
    const told = toldIn(t, key);
    if (told === null) return;
    resolve(t, told.card);
    t.prepare('DELETE FROM meta WHERE key = ?').run([key]);
  }
  /** The link of such a card, for its buttons. Whoever answers settles the card, so it is forgotten here first. */
  answered(t: Tx, cardId: string): Link {
    const link = linksIn(t, 'on', 'held').find((x) => toldIn(t, cardKey(x))?.card === cardId);
    if (link === undefined)
      throw new XinuError('conflict', 'this was settled already', { reason: 'changed_since' });
    t.prepare('DELETE FROM meta WHERE key = ?').run([cardKey(link)]);
    return link;
  }
}
const toldIn = (r: Reader, key: string): Told | null => {
  const value = meta(r, key);
  return value === null ? null : (JSON.parse(value) as Told);
};
