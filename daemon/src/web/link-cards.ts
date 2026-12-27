import type { Audience } from '../engine/automation-visibility.ts';
import { type CacheKey, DAY_MS, type WebCache } from './cache.ts';
import type { FetchOrder, Page, PageFetcher } from './fetch/pipeline.ts';
import { type Shrink, pictureType } from './fetch/pictures.ts';
import { FROM_WEB } from './results.ts';
import { plainAddress } from './address-record.ts';

export interface Picture {
  sha256: string;
  size: number;
}
/** What the phone draws for a link: nothing of it comes from the bot. Both pictures are PNG blobs of ours. */
export interface LinkCard {
  url: string;
  title: string;
  site: string;
  icon?: Picture;
  picture?: Picture;
}
export interface LinkCards {
  /**
   * Null for a page that was not opened in this space in the last day, for all or for this device. That it was opened for
   * another one alone is not told. Asking for it opens nothing.
   */
  of(space: string, url: string, deviceId: string): Promise<LinkCard | null>;
}

const PARTS = {
  icon: { side: 64, maxBytes: 1_000_000 },
  picture: { side: 640, maxBytes: 5_000_000 },
} as const;
type Part = keyof typeof PARTS;
const MOST_WAITING = 20;
const ACCEPT = 'image/png, image/jpeg, image/webp, image/gif, image/x-icon';

type Read = Pick<FetchOrder, 'space' | 'url' | 'audience'> & { isKept: boolean };

/** Makes the cards of pages that were read, one after the other and after the bot has its answer (rule 24a). */
export class PageCards implements LinkCards {
  readonly #p: { cache: WebCache; pages: PageFetcher; shrink: Shrink };
  readonly #waiting: { o: Read; page: Page }[] = [];
  #stop = new AbortController();
  #work: Promise<void> | null = null;

  constructor(p: { cache: WebCache; pages: PageFetcher; shrink: Shrink }) {
    this.#p = p;
  }

  /** `isKept`: the page was there already, so a card that its reader has is as new as it is. */
  read(o: Read, page: Page): void {
    if (page.card === undefined || o.audience === 'nobody' || this.#stop.signal.aborted) return;
    this.#waiting.push({ o, page });
    if (this.#waiting.length > MOST_WAITING) this.#waiting.shift();
    this.#work ??= this.#all().finally(() => (this.#work = null));
  }
  /** When there is nothing left to do. */
  async done(): Promise<void> {
    while (this.#work !== null) await this.#work;
  }
  async stop(): Promise<void> {
    this.#waiting.length = 0;
    this.#stop.abort();
    await this.done();
  }

  async of(space: string, url: string, deviceId: string): Promise<LinkCard | null> {
    const plain = plainAddress(url);
    if (plain === null) return null;
    return (await this.#at(space, plain.href, deviceId)) ?? (await this.#at(space, plain.href, ALL));
  }

  async #at(space: string, url: string, privateTo: string): Promise<LinkCard | null> {
    const { cache } = this.#p;
    const key = keyOf({ space, privateTo }, url, 'card');
    const card = await cache.get<Pick<LinkCard, 'url' | 'title' | 'site'>>(key);
    if (card === null) return null;
    const [icon, picture] = (['icon', 'picture'] as const).map((part) =>
      cache.bytesOf(keyOf({ space, privateTo }, card.value.url, part)),
    );
    return {
      ...card.value,
      ...(icon == null ? {} : { icon }),
      ...(picture == null ? {} : { picture }),
    };
  }

  async #all(): Promise<void> {
    for (let next = this.#waiting.shift(); next !== undefined; next = this.#waiting.shift())
      await this.#one(next.o, next.page);
  }

  async #one({ space, url, audience, isKept }: Read, { finalUrl, title, card }: Page): Promise<void> {
    if (card === undefined || audience === 'nobody') return;
    const { cache } = this.#p;
    const whose = { space, privateTo: audience === 'space' ? ALL : audience.device };
    const asked = plainAddress(url)?.href ?? finalUrl;
    if (isKept && (await cache.get(keyOf(whose, asked, 'card'))) !== null) return;
    for (const part of ['icon', 'picture'] as const) {
      const small = await this.#small(card[part], part);
      if (small === null) continue;
      const about = { mediaType: 'image/png', labels: FROM_WEB, ttl: DAY_MS };
      cache.putBytes(keyOf(whose, finalUrl, part), small, about);
    }
    const value = { url: finalUrl, title, site: card.site || new URL(finalUrl).hostname };
    for (const at of new Set([finalUrl, asked]))
      cache.put(keyOf(whose, at, 'card'), { value, labels: FROM_WEB, ttl: DAY_MS });
  }

  /** A card without a picture is a card, so whatever goes wrong with one leaves it out. */
  async #small(address: string | undefined, part: Part): Promise<Uint8Array | null> {
    const url = address === undefined ? null : plainAddress(address);
    if (url === null) return null;
    const { side, maxBytes } = PARTS[part];
    const { signal } = this.#stop;
    try {
      const { got } = await this.#p.pages.follow(url, { signal, accept: ACCEPT, maxBytes });
      if (got.status !== 200 || pictureType(got.body) === null) return null;
      return await this.#p.shrink(got.body, side, signal);
    } catch {
      return null;
    }
  }
}

/** Who may see a card, where it is no single device. */
const ALL = '';
const keyOf = (whose: { space: string; privateTo: string }, url: string, part: Part | 'card'): CacheKey => ({
  ...{ kind: 'fetch', ...whose, url, part },
});
