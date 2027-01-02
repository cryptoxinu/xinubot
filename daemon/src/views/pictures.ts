import type { Json, View } from '@xinu/proto';
import { inThread } from '../gateway/files.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { isObject } from './form.ts';

/** The pictures of a view: files that its own conversation shows already, looked at by their bytes (R-415, point 5). */

const SHA = /^[0-9a-f]{64}$/;
/** As many as one view can hold in a few rows of twelve. */
const MOST = 200;

/** Every digest that stands where a view has a picture, whatever else is wrong with it. */
function digestsIn(v: Json, found: Set<string>, depth = 0): void {
  if (depth > 8) return;
  if (Array.isArray(v)) for (const x of v) digestsIn(x, found, depth + 1);
  else if (isObject(v))
    for (const [k, x] of Object.entries(v)) {
      const list = k === 'pictures' && Array.isArray(x) ? x : [x];
      if (['blob', 'picture', 'pictures'].includes(k))
        for (const s of list) if (typeof s === 'string' && SHA.test(s)) found.add(s);
      digestsIn(x, found, depth + 1);
    }
}

/** Whether the first bytes are those of a picture that both apps draw. A name can say anything. */
function isPicture(data: Uint8Array): boolean {
  const head = Buffer.from(data.subarray(0, 12)).toString('latin1');
  return (
    head.startsWith('\x89PNG\r\n\x1a\n') ||
    head.startsWith('\xff\xd8\xff') ||
    /^GIF8[79]a/.test(head) ||
    /^RIFF[^]{4}WEBP/.test(head) ||
    /^[^]{4}ftyp(heic|heix|mif1)/.test(head)
  );
}

async function firstBytes(blobs: BlobStore, sha: string): Promise<Uint8Array> {
  for await (const chunk of blobs.open(sha)) return chunk;
  return new Uint8Array();
}

/** Those of the digests in a raw view that this conversation shows and that are pictures. */
export async function picturesFor(
  p: { store: Store; blobs: BlobStore },
  raw: Json,
  threadId: string,
): Promise<ReadonlySet<string>> {
  const asked = new Set<string>();
  digestsIn(raw, asked);
  if (asked.size === 0) return asked;
  const there = p.store.readTx((r) => [...asked].slice(0, MOST).filter((sha) => inThread(r, sha, threadId)));
  const good = new Set<string>();
  for (const sha of there) if (isPicture(await firstBytes(p.blobs, sha))) good.add(sha);
  return good;
}

/** The files that a stored view holds. */
export const filesOf = (view: View): string[] => [
  ...new Set([
    ...(view.sketch?.flatMap((item) => item.picture ?? []) ?? []),
    ...view.blocks.flatMap((b) => [
      ...(b.type === 'media' ? b.pictures.map((x) => x.blob) : []),
      ...(b.type === 'list' ? b.rows.flatMap((r) => r.picture ?? []) : []),
    ]),
  ]),
];
