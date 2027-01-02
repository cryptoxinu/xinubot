import { randomUUID } from 'node:crypto';
import type { DigestCard, DigestItem } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { Registry } from '../../registry.ts';
import type { Store } from '../../store/index.ts';
import type { BlobStore } from '../../store/index.ts';
import { wholeText } from '../cut.ts';
import { type StoredCall, readBlob, readJson } from '../stored.ts';

/** A time for which a source has nothing to say, because it was down or was not yet connected. */
export type DigestGap = { source: string; from: number; to: number };
type GapsIn = (runId: string, from: number, to: number) => DigestGap[];
const gaps = new Registry<string, GapsIn>('digest gaps');
/** In `wire`: whoever brings a source says where it is not whole. */
export const registerDigestGaps = (fn: GapsIn): void => gaps.add(`${gaps.keys().length}`, fn);

/**
 * Whoever has given a run what its digest is made of. It holds the card against that, once more and as it is now, and gives
 * it back put right; null for a run that got nothing from it. The other items are for the check of their references.
 */
type DigestCheck = (runId: string, card: DigestCard) => Promise<DigestCard | null>;
const checks = new Registry<string, DigestCheck>('check of a digest');
/** In `wire`. `kind`: that of the sources of its items. */
export const registerDigestCheck = (kind: string, fn: DigestCheck): void => checks.add(kind, fn);

/** The conversation that an item stands for, as a draft that answers it names it. Null for a reference that is none. */
type ThreadBehind = (ref: string) => ({ channel: string; account: string } & Record<string, string>) | null;
const threads = new Registry<string, ThreadBehind>('thread behind an item');
/** In `wire`, for the kinds of items that can be answered. */
export const registerDigestThread = (kind: string, fn: ThreadBehind): void => threads.add(kind, fn);
export const threadBehind = ({ kind, ref }: DigestItem['source']): ReturnType<ThreadBehind> =>
  threads.get(kind)?.(ref) ?? null;

export interface DigestArgs {
  title: string;
  range: { from: number; to: number };
  leftOut: number;
  items: Omit<DigestItem, 'id'>[];
}

/** The card, with what code alone may say in it: the ids, and where something is missing (rule 28). */
export async function digestCard(
  a: DigestArgs,
  o: { store: Store; blobs: BlobStore; runId: string },
): Promise<DigestCard> {
  if (a.range.from >= a.range.to)
    throw new XinuError('invalid_argument', 'range.from must be before range.to');
  let card: DigestCard = {
    ...{ title: a.title, range: { ...a.range, gaps: [] }, leftOut: a.leftOut },
    items: a.items.map((i) => ({ id: randomUUID(), ...i })),
  };
  const sure = new Set<string>();
  for (const kind of checks.keys()) {
    const put = await checks.get(kind)?.(o.runId, card);
    if (put === null || put === undefined) continue;
    // What it knows has a reference of its own by now.
    const before = new Set(card.items.map((i) => i.source.ref));
    for (const i of put.items) if (i.source.kind === kind && !before.has(i.source.ref)) sure.add(i.id);
    card = put;
  }
  const texts = await resultsOf(o);
  const strange = card.items.find(
    ({ id, source }) => !sure.has(id) && !texts.some((text) => stands(source.ref, text)),
  );
  if (strange !== undefined)
    throw new XinuError(
      'invalid_argument',
      `no tool of this run has returned the reference ${JSON.stringify(strange.source.ref.slice(0, 80))}; use the ids from the results`,
    );
  const { from, to } = card.range;
  const missing = gaps
    .keys()
    .flatMap((k) => gaps.get(k)?.(o.runId, from, to) ?? [])
    .map((g) => ({ from: Math.max(from, g.from), to: Math.min(to, g.to) }))
    .filter((g) => g.from < g.to);
  return { ...card, items: card.items.map(asAnswerable), range: { from, to, gaps: merged(missing) } };
}

/** What names no conversation cannot be answered, and a button that is refused is worse than none. It can still be put away. */
const asAnswerable = (i: DigestItem): DigestItem =>
  i.actions.includes('draft_reply') && threadBehind(i.source) === null
    ? { ...i, actions: [...i.actions.filter((a) => a !== 'draft_reply' && a !== 'dismiss'), 'dismiss'] }
    : i;

function merged(all: { from: number; to: number }[]): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const g of all.toSorted((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last !== undefined && g.from <= last.to) last.to = Math.max(last.to, g.to);
    else out.push({ ...g });
  }
  return out;
}

/** What the tools of this run have answered, but for what the bot wrote itself. */
async function resultsOf(o: { store: Store; blobs: BlobStore; runId: string }): Promise<string[]> {
  const rows = o.store.readTx((r) =>
    r
      .prepare(
        "SELECT result_blob FROM steps WHERE run_id = ? AND kind = 'tool' AND status = 'done' AND result_blob IS NOT NULL",
      )
      .all([o.runId]),
  );
  const texts: string[] = [];
  for (const row of rows) {
    const { result } = await readJson<StoredCall>(o.blobs, String(row['result_blob']));
    if (result === undefined || result.isError || result.origin === 'agent') continue;
    texts.push(
      result.full === undefined
        ? wholeText(result.content)
        : new TextDecoder().decode(await readBlob(o.blobs, result.full)),
    );
  }
  return texts;
}

/** Whether the reference stands there as a whole, and not as a part of a longer one. */
function stands(ref: string, text: string): boolean {
  const isPart = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}_-]/u.test(c);
  for (let at = text.indexOf(ref); at !== -1; at = text.indexOf(ref, at + 1))
    if (!isPart(text[at - 1]) && !isPart(text[at + ref.length])) return true;
  return false;
}
