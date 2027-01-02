import type { JsonObject } from '@xinu/proto';
import type { Called } from '../../src/tools/types.ts';
import type { AtWork } from './engine-start.ts';
import { said, words } from './core-tools.ts';
import type { WebLab } from './web-lab.ts';

export interface Opened {
  called: Called;
  /** The facts of each address, in the order in which they were asked for. */
  pages: JsonObject[];
  /** The text of a page without its boundary. */
  text(i?: number): string;
}
export async function open(
  x: Pick<WebLab, 'call'>,
  w: AtWork,
  urls: string | string[],
  more: JsonObject = {},
): Promise<Opened> {
  const list = typeof urls === 'string' ? [urls] : urls;
  const called = await x.call(w, 'web_fetch', { op: 'fetch', urls: list, ...more });
  // A single address that is refused before the tool runs is an error of the call.
  const refused: JsonObject = { status: 'error', error: { code: called.code ?? '', message: words(called) } };
  const pages = called.isError === true ? [refused] : (said(called)['pages'] as JsonObject[]);
  return {
    ...{ called, pages },
    text(i = 0) {
      const block = called.content[Number(pages[i]?.['block'] ?? 0)];
      return block?.type === 'text' ? block.text.split('\n').slice(1, -1).join('\n') : '';
    },
  };
}
const SITES = ['example.com', 'example.org', 'example.net'];
/** A run whose owner has named the sites of the examples, so that what it reads there does not bind it. */
export const task = (x: Pick<WebLab, 'p'>, sites = SITES, more = ''): Promise<AtWork> => {
  const thread = x.p.thread();
  x.p.say(thread, `Please look at ${sites.map((s) => `https://${s}/`).join(' and ')}. ${more}`);
  return x.p.atWork({ thread });
};
/** The code and the words of an address that was not opened. */
export const errorOf = (page: JsonObject | undefined): string => {
  const e = page?.['error'] as { code: string; message: string } | undefined;
  return e === undefined ? ((page?.['reason'] ?? page?.['status']) as string) : `${e.code}: ${e.message}`;
};
/** What the tool notes of a page. */
export const noteOf = (page: JsonObject | undefined): string => (page?.['note'] ?? '') as string;
export const LONG = 'A tent keeps you dry when it rains, and it weighs less than you think. '.repeat(5);
