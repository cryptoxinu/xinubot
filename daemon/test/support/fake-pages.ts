import type { FetchItem, FetchPage } from '../../src/tools/web/fetch-tool.ts';

/** The web of a watch, as `web` hands it over: text by address, or why it is not read. */
export class FakePages {
  readonly at = new Map<string, string | string[] | { reason: string }>();
  readonly asked: { space: string; url: string; maxAgeMs?: number; whole?: true; select?: string }[] = [];

  set(url: string, text: string | string[] | { reason: string }): void {
    this.at.set(url, text);
  }
  readonly fetch: FetchPage = (space, url, _by, _signal, maxAgeMs, how) => {
    this.asked.push({ space, url, ...(maxAgeMs === undefined ? {} : { maxAgeMs }), ...how });
    const found = this.at.get(url);
    const unread = (reason: string): FetchItem => ({
      ...{ status: 'not_read', requestedUrl: url, reason, browser: false },
    });
    if (found === undefined) return Promise.resolve(unread('refused'));
    if (typeof found === 'object' && 'reason' in found) return Promise.resolve(unread(found.reason));
    const [text, parts] = typeof found === 'string' ? [found, undefined] : [found.join('\n'), found];
    return Promise.resolve({
      ...{ status: 'ok', requestedUrl: url, finalUrl: url, title: 'Shop', text, cached: false, via: 'local' },
      ...(how?.select === undefined ? {} : { parts: parts ?? [] }),
    });
  };
}
