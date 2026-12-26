import type { Json, JsonObject, Labels } from '@xinu/proto';
import { NONE } from '../tools/labels.ts';
import type { StoredResult } from '../tools/stored.ts';
import type { ToolResult } from '../tools/types.ts';
import { type Link, type ReadStep, addressesIn } from './address-record.ts';
import type { Citation } from './types.ts';

/** What strangers wrote. */
export const FROM_WEB: Labels = { ...NONE, untrusted: true };

/** The facts of a call as the first block, and texts of pages in blocks of their own, so that no page can add a fact. */
export const webResult = (facts: JsonObject, texts: readonly string[] = []): ToolResult => ({
  content: [JSON.stringify(facts), ...texts].map((text) => ({ type: 'text', text })),
  ...{ origin: 'untrusted', labels: FROM_WEB },
});

const isObject = (x: Json): x is JsonObject => typeof x === 'object' && x !== null && !Array.isArray(x);
/** The first block of `webResult`, as it was stored. */
export const factsIn = (r: Pick<StoredResult, 'content'>): JsonObject => {
  const [first] = r.content;
  if (first?.type !== 'text') return {};
  try {
    const v = JSON.parse(first.text) as Json;
    return isObject(v) ? v : {};
  } catch {
    return {};
  }
};
const rows = (v: Json | undefined): JsonObject[] => (Array.isArray(v) ? v : []).filter(isObject);
const textIn = (o: JsonObject, k: string): string => (typeof o[k] === 'string' ? o[k] : '');

/** The browser puts it first into the text of the page, which begins with a mark of our own. */
const titleOfPage = (b: StoredResult['content'][number] | undefined): string =>
  b?.type === 'text' ? (/^\[page [0-9a-f]+: [^\n]*\]\ntitle: (.*)/.exec(b.text)?.[1] ?? '') : '';

/** The sources that a call of a tool of the web has given, with their marks. The browser gives one page at a time. */
export function citedIn(r: Pick<StoredResult, 'content'>, retrievedAt: number): Citation[] {
  const f = factsIn(r);
  const all = ['results', 'posts', 'pages', 'sources'].flatMap((k) => rows(f[k]));
  const seen =
    textIn(f, 'source') === '' ? [] : [{ ...f, ref: textIn(f, 'source'), title: titleOfPage(r.content[1]) }];
  return [...all, ...seen].flatMap((x) => {
    const [ref, url] = [textIn(x, 'ref'), textIn(x, 'url')];
    const title = textIn(x, 'title') || textIn(x, 'author');
    return ref === '' || url === '' ? [] : [{ ref, url, title, retrievedAt }];
  });
}

/** The addresses of what our own search found. Nothing of a title, a snippet or a post counts. */
export const searchLinks = ({ result }: ReadStep): Link[] => {
  const f = factsIn(result);
  return [...rows(f['results']), ...rows(f['posts'])].flatMap((x) => {
    const url = textIn(x, 'url');
    return url === '' ? [] : [{ url, from: 'search' }];
  });
};

/**
 * The links that stand on the pages that were read. Their source is the site that answered, however the page looks. The
 * address that a site led to is none of them.
 */
export const pageLinks = ({ result }: ReadStep): Link[] =>
  rows(factsIn(result)['pages'])
    .filter((x) => typeof x['block'] === 'number')
    .flatMap((x) => {
      const from = URL.parse(textIn(x, 'url'))?.origin;
      const text = result.content[Number(x['block'])];
      if (from === undefined || text?.type !== 'text') return [];
      return addressesIn(text.text).map((url) => ({ url, from }));
    });
