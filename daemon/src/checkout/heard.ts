import { isOneSite, siteOf } from '../browser/page/tab.ts';
import type { Reader } from '../engine/rows.ts';
import type { StoredStep } from '../runtime/context.ts';
import type { Part } from '../runtime/history.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { BROWSER_TOOL } from '../tools/browser/browser-tool.ts';
import { isFromOutside } from '../tools/labels.ts';
import { type StoredCall, type StoredResult, readJson } from '../tools/stored.ts';
import { threadsAbove } from '../web/address-record.ts';
import { TOOL } from './names.ts';

/** Of more nobody looks through all, and then the owner is asked. */
const MOST_STEPS = 600;

export interface HeardParts {
  store: () => Store;
  blobs: () => Pick<BlobStore, 'open'>;
}

/**
 * Whether anything in this work was written by somebody else than the owner and this very shop (R-700). A card on "Always"
 * pays without a sheet only where nothing was: a mail or another page could have asked for the purchase. What cannot be
 * read any more counts as such.
 */
export async function heardOutside(
  p: HeardParts,
  at: { threadId: string; stepId: string },
  shop: string,
): Promise<boolean> {
  const steps = p.store().readTx((r) => stepsOfTask(r, at.threadId, at.stepId));
  if (steps.length > MOST_STEPS) return true;
  for (const s of steps) {
    const isOutside = await (
      s.tool === null ? isAsked(p, s.blob, shop) : isRead(p, s.tool, s.blob, shop)
    ).catch(() => true);
    if (isOutside) return true;
  }
  return false;
}

async function isRead(p: HeardParts, tool: string, blob: string, shop: string): Promise<boolean> {
  const { result } = await readJson<StoredCall>(p.blobs(), blob);
  if (result === undefined || !isFromOutside(result.labels)) return false;
  // What this tool itself tells is of a page that the browser has read before it.
  return tool !== TOOL && (tool !== BROWSER_TOOL || !isOfShop(result, shop));
}
/** The first block is of our own code, and all that a page says stands behind it (`browser-tool.ts`). */
function isOfShop({ content }: StoredResult, shop: string): boolean {
  const [first] = content;
  if (first?.type !== 'text') return false;
  const { url } = JSON.parse(first.text) as { url?: unknown };
  // Without a page it only tells how a press ended.
  if (url === undefined) return content.length === 1;
  return typeof url === 'string' && isAtShop(url, shop);
}
export const isAtShop = (url: string, shop: string): boolean => {
  const [u, s] = [URL.parse(url), URL.parse(shop)];
  return u?.protocol === 'https:' && s !== null && isOneSite(siteOf(u.href), siteOf(s.href));
};

/** What went to a model beside the results of its calls: pasted words, files, notes and what was recalled. */
async function isAsked(p: HeardParts, blob: string, shop: string): Promise<boolean> {
  const { v, input } = await readJson<StoredStep>(p.blobs(), blob);
  // The results are read where they came from.
  const parts = input.flatMap((e) => e.parts).filter((x) => x.kind !== 'result');
  return (v as number) !== 2 || parts.some((x) => isFromOutside(x.labels) && !isAddress(x, shop));
}
/** "Buy this for me", with the address of the thing at that shop copied into it, is the owner's own order. */
function isAddress({ kind, block, strange = [] }: Part, shop: string): boolean {
  if (kind !== 'owner' || block.type !== 'text' || strange.length === 0) return false;
  return strange.every(({ start, end }) => {
    const text = block.text.slice(start, end).trim();
    return text === '' || (!/\s/.test(text) && isAtShop(text, shop));
  });
}

interface TaskStep {
  /** Null: a step of a model. */
  tool: string | null;
  blob: string;
}
/** In every thread of the task, each since it was last emptied. */
function stepsOfTask(r: Reader, threadId: string, but: string): TaskStep[] {
  return r
    .prepare(
      `WITH RECURSIVE task (id) AS (
         VALUES (?1) UNION SELECT c.thread_id FROM task t JOIN runs p ON p.thread_id = t.id JOIN runs c ON c.parent_id = p.id)
       SELECT s.kind, s.tool, s.result_blob FROM task t JOIN runs u ON u.thread_id = t.id JOIN steps s ON s.run_id = u.id
       WHERE s.result_blob IS NOT NULL AND s.id <> ?2
         AND s.started_at > ifnull((SELECT max(started_at) FROM sessions
           WHERE thread_id = t.id AND reason = 'reset'), 0)
       ORDER BY s.started_at DESC, s.id DESC LIMIT ?3`,
    )
    .all([threadsAbove(r, threadId).at(-1) ?? threadId, but, MOST_STEPS + 1])
    .map((s) => ({
      tool: s['kind'] === 'model' ? null : String(s['tool']),
      blob: String(s['result_blob']),
    }));
}
