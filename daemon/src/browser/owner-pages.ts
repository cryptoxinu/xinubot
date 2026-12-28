import type { SignInAnswer, SignInCard } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { threadFor } from './challenges.ts';
import type { Browser } from './service.ts';

/** A browser that has to start first needs its time, and one that others work in may be a while. The app waits a little longer. */
const OPENS_MS = 90_000;

/** The page of a site at which the owner signs in from Connections, where no bot asked for it (L36a). */
export interface SitePages {
  /** Opens it, or gives the one that waits already, also when a bot has asked for that. */
  open(account: string): Promise<SignInAnswer>;
  /** The same for a request that comes again. It waits for one that is being opened, and opens none itself. */
  shown(account: string): Promise<SignInAnswer | null>;
}
declare module '../host.ts' {
  interface PortMap {
    sitePages: SitePages;
  }
}

export interface OwnerPagesParts {
  clock: Clock;
  store(): Store;
  browser: Pick<Browser, 'take' | 'siteFor' | 'bySignIn' | 'drop' | 'challenges' | 'sites'>;
  failed(what: string, e: unknown): void;
}

export class OwnerPages implements SitePages {
  readonly #p: OwnerPagesParts;
  readonly #opening = new Map<string, Promise<SignInAnswer>>();

  constructor(p: OwnerPagesParts) {
    this.#p = p;
  }

  open(account: string): Promise<SignInAnswer> {
    const there = this.#opening.get(account);
    if (there !== undefined) return there;
    const work = this.#open(account).finally(() => this.#opening.delete(account));
    this.#opening.set(account, work);
    return work;
  }
  shown(account: string): Promise<SignInAnswer | null> {
    return this.#opening.get(account) ?? Promise.resolve(this.#waiting(account));
  }

  async #open(account: string): Promise<SignInAnswer> {
    const { browser, clock, failed } = this.#p;
    browser.sites.requireOpen();
    const there = this.#waiting(account);
    if (there !== null) return there;
    const who = { runId: null, space: this.#spaceOf(account), signingIn: true as const };
    const late = new AbortController();
    const timer = clock.setTimer(OPENS_MS, () => {
      late.abort();
    });
    try {
      const { signal } = late;
      const tab = await browser.take({ ...who, as: { account } }, { signal });
      try {
        // A bot may have asked for the same while this one waited for a tab.
        const meanwhile = this.#waiting(account);
        if (meanwhile !== null) {
          await browser.drop(tab);
          return meanwhile;
        }
        await browser.bySignIn(tab, browser.siteFor(account, who), signal);
        const waits = browser.challenges.signInAt(account);
        const answer = this.#waiting(account);
        if (waits === null || answer === null) throw new XinuError('tool_failed', 'the page is gone');
        // No run takes the tab over. The profile keeps the sign-in, and the page has done its part.
        waits.end
          .then(() => browser.drop(tab))
          .catch((e: unknown) => {
            failed('browser.owner_page', e);
          });
        return answer;
      } catch (e) {
        await browser.drop(tab).catch(() => undefined);
        throw e;
      }
    } catch (e) {
      if (e instanceof XinuError && e.details?.['reason'] === 'pin_limit')
        throw new XinuError('conflict', 'two other pages wait for you already: finish one of them first', {
          reason: 'pin_limit',
        });
      if (late.signal.aborted) throw new XinuError('timeout', 'the page did not open in time: try again');
      throw e;
    } finally {
      timer.cancel();
    }
  }

  #spaceOf(account: string): string {
    return this.#p.store().readTx((r) => {
      const row = r.prepare("SELECT space FROM accounts WHERE id = ? AND kind = 'site'").get([account]);
      if (row === undefined) throw new XinuError('not_found', 'there is no such site');
      const space = String(row['space']);
      // Looked at before a page opens: without its card nobody could say that they are done.
      if (threadFor(r, space) === null)
        throw new XinuError('conflict', 'there is no chat yet in which this sign-in could stand');
      return space;
    });
  }
  #waiting(account: string): SignInAnswer | null {
    const cardId = this.#p.browser.challenges.signInAt(account)?.cardId;
    if (cardId === undefined) return null;
    const row = this.#p.store().readTx((r) => r.prepare('SELECT body FROM cards WHERE id = ?').get([cardId]));
    const { site } = JSON.parse(String(row?.['body'] ?? '{}')) as Partial<SignInCard>;
    return site === undefined ? null : { status: 'on_page', card: cardId, site, until: site.until };
  }
}
