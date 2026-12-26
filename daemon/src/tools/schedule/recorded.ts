import type { ContentBlock } from '../../models/types.ts';
import type { ReadPage } from '../../scheduler/scripts.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import { type StoredCall, readJson } from '../stored.ts';

const MOST_PAGES = 20;

interface PageItem {
  status: string;
  url?: string;
  requestedUrl?: string;
  block?: number;
}
const textOf = (b: ContentBlock | undefined): string => (b?.type === 'text' ? b.text : '');
/** Without the boundary that keeps a page apart from the words around it. A script gets the text alone. */
const inside = (block: string): string => {
  const [first = '', ...rest] = block.split('\n');
  return first.startsWith('[page ') ? rest.slice(0, -1).join('\n') : block;
};

/** The pages that this run has read with `web_fetch`, each by the address that it was asked for and by its own. */
export async function recordedPages(store: Store, blobs: BlobStore, runId: string): Promise<ReadPage[]> {
  const steps = store.readTx((r) =>
    r
      .prepare(
        `SELECT result_blob FROM steps WHERE run_id = ? AND kind = 'tool' AND tool = 'web_fetch' AND status = 'done'
           AND result_blob IS NOT NULL ORDER BY n DESC LIMIT ?`,
      )
      .all([runId, MOST_PAGES]),
  );
  const pages = new Map<string, string>();
  for (const s of steps) {
    const { result } = await readJson<StoredCall>(blobs, String(s['result_blob']));
    const [head, ...texts] = result?.content ?? [];
    for (const page of pagesIn(textOf(head))) {
      if (page.status !== 'ok' || page.block === undefined) continue;
      const text = inside(textOf(texts[page.block - 1]));
      // The newest reading of a page counts.
      for (const url of [page.requestedUrl, page.url])
        if (url !== undefined && !pages.has(url)) pages.set(url, text);
    }
  }
  return [...pages].map(([url, text]) => ({ url, text }));
}
function pagesIn(head: string): PageItem[] {
  try {
    const { pages } = JSON.parse(head) as { pages?: PageItem[] };
    return Array.isArray(pages) ? pages : [];
  } catch {
    // A result of another form has no page in it.
    return [];
  }
}

/** What was being read when a bot had an idea of its own, for the owner: the site, or the tool. */
export async function sourceOf(
  store: Store,
  blobs: BlobStore,
  sources: readonly { stepId: string; tool: string; label: string }[],
): Promise<string> {
  const last = sources.findLast((s) => s.label === 'untrusted');
  if (last === undefined) return 'something from outside';
  if (last.tool !== 'web_fetch') return `what ${last.tool} gave back`;
  const blob = store.readTx((r) =>
    r.prepare('SELECT result_blob FROM steps WHERE id = ?').get([last.stepId]),
  )?.['result_blob'];
  if (typeof blob !== 'string') return 'a web page';
  const { call } = await readJson<StoredCall>(blobs, blob);
  const [url = ''] = (call.args as { urls?: string[] }).urls ?? [];
  const host = URL.parse(url)?.hostname;
  return host === undefined ? 'a web page' : `a page of ${host}`;
}
