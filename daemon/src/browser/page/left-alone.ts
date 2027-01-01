import type { Frame, JSHandle, Page, Request } from 'playwright-core';
import { withDeadline } from '../../clock.ts';
import type { Clock } from '../../ports.ts';
import { noteHands } from './in-page.ts';

/** So long a document has to say whether somebody has touched it. */
const TELL_MS = 2000;
const EMPTY = 'about:blank';

export interface LeftAloneParts {
  clock: Clock;
  /** What goes to a host of advertising signs nobody in or out. */
  isOfAds(host: string): boolean;
}

/**
 * Whether whoever is signed in here can only be the one who was signed in when the page opened. A site can take somebody else
 * in without another document, so neither the page nor its address says it. For that a hand has to touch a page of this
 * profile, or something has to be asked of the network. This hears of both, and of every other page of the profile. Whatever
 * it cannot tell counts as a change, and a change stays one.
 */
export class LeftAlone {
  readonly #page: Page;
  readonly #p: LeftAloneParts;
  /** Of each document that has stood here since. One that is gone says nothing any more, and that counts as a change. */
  readonly #hands: Promise<JSHandle<ReturnType<typeof noteHands>> | null>[] = [];
  readonly #known = new Set<Frame>();
  #isOpening = true;
  #hasChanged = false;

  private constructor(page: Page, p: LeftAloneParts) {
    [this.#page, this.#p] = [page, p];
    const context = page.context();
    // The empty page that Chrome opens with is nobody's.
    if (context.pages().some((other) => other !== page && other.url() !== EMPTY)) this.#hasChanged = true;
    context.on('page', this.#changes);
    context.on('request', this.#asks);
    page.on('framenavigated', this.#goesOn);
    page.on('frameattached', this.#attached);
    // Also while the page loads: over an open socket the site can take somebody else in later, without another request.
    page.on('websocket', this.#changes);
    page.once('close', this.#changes);
  }

  /** From an empty page on, so that no hand gets to the one of before while the next one loads. Null: it did not empty. */
  static async begin(page: Page, p: LeftAloneParts): Promise<LeftAlone | null> {
    const isEmpty = await page.goto(EMPTY).then(
      () => true,
      () => false,
    );
    return isEmpty ? new LeftAlone(page, p) : null;
  }

  /** Code has opened the page, and it has loaded. From here on it goes on by nobody's wish but that of somebody else. */
  opened(): void {
    this.#isOpening = false;
    // A frame that has shown no document of its own was not listened to.
    if (!this.#page.frames().every((f) => this.#known.has(f))) this.#changes();
  }

  async holds(): Promise<boolean> {
    const touched = await Promise.all(
      this.#hands.map(async (h) => {
        const there = await h;
        return there === null || (await this.#soon(there.evaluate((x) => x.isTouched()))) !== false;
      }),
    );
    // Read last, for something can have happened while the documents were asked.
    return !this.#isOpening && !this.#hasChanged && !touched.includes(true);
  }

  readonly #changes = (): void => {
    this.#hasChanged = true;
    const context = this.#page.context();
    context.off('page', this.#changes);
    context.off('request', this.#asks);
    this.#page.off('framenavigated', this.#goesOn);
    this.#page.off('frameattached', this.#attached);
    this.#page.off('websocket', this.#changes);
    this.#page.off('close', this.#changes);
  };
  readonly #asks = (q: Request): void => {
    if (this.#p.isOfAds(URL.parse(q.url())?.hostname ?? '')) return;
    if (!this.#isOpening || isElsewhere(q, this.#page)) this.#changes();
  };
  /** Also where a script only writes another address: that is how such a site shows that it has gone on. */
  readonly #goesOn = (f: Frame): void => {
    if (!this.#isOpening) return void this.#changes();
    this.#known.add(f);
    this.#hands.push(this.#soon(f.evaluateHandle(noteHands)));
  };
  readonly #attached = (): void => {
    if (!this.#isOpening) this.#changes();
  };
  /** Null when it does not say in time, or no more. */
  #soon<T>(work: Promise<T>): Promise<T | null> {
    return withDeadline(this.#p.clock, TELL_MS, work, () => new Error('late')).catch(() => null);
  }
}

/** Another page of the profile asks. What has no page is a worker of the site, or a window that `page` tells of. */
function isElsewhere(q: Request, page: Page): boolean {
  try {
    return q.frame().page() !== page;
  } catch {
    return false;
  }
}
