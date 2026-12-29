import type { ErrorCode, Json, Labels, Origin } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { ContentBlock } from '../models/types.ts';
import type { BlobStore, Tx } from '../store/index.ts';
import type { ToolWait, Unsupported } from './types.ts';

/** What the blob of a tool step holds. Without a result the call still waits. */
export interface StoredCall {
  v: 1;
  callId: string;
  /** The arguments as they were given while the call waits; afterwards without secrets and without those in `left`. */
  call: { name: string; operation: string; args: Json; left?: string[] };
  /** A local input was about to be dispatched and may already have landed. */
  inputStarted?: true;
  /** What the tool itself waits for. An action that waits is found by its step. */
  wait?: ToolWait;
  /** The cards that the call has waited for, in their order. */
  asked?: string[];
  /** The cards that it has made since then, for a crash before its next wait or its end. */
  made?: MadeCard[];
  result?: StoredResult;
  /** The model has read "still waiting". `over`: the result here is how it ended, which the model has not read yet. */
  late?: 'waiting' | 'over';
}
/** A card of a call: known by its place among those that the call made since its last wait, and by what it says. */
export interface MadeCard {
  id: string;
  digest: string;
}
export interface StoredResult {
  content: ContentBlock[];
  isError: boolean;
  origin: Origin;
  labels: Labels;
  code?: ErrorCode;
  unsupported?: Unsupported;
  /** Where the work of the run stood right after it, as code says it. */
  stands?: string;
  /** The owner has read what came of it, and nothing is left to say. */
  ends?: true;
  /** The blob with the whole of a long result. */
  full?: string;
  /** The files that are kept for this step: it has a reference to each. */
  holds?: string[];
}

// eslint-disable-next-line @typescript-eslint/require-await
async function* whole(data: Uint8Array): AsyncGenerator<Uint8Array> {
  yield data;
}
const bytesOf = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v));

export async function readBlob(blobs: Pick<BlobStore, 'open'>, sha256: string): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const p of blobs.open(sha256)) parts.push(p);
  return Buffer.concat(parts);
}
export async function readJson<T>(blobs: Pick<BlobStore, 'open'>, sha256: string): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await readBlob(blobs, sha256))) as T;
}

/** The files that a step keeps beside its own blob, as that says. They go with it. */
export function heldBy(stored: {
  holds?: string[];
  result?: Pick<StoredResult, 'full' | 'holds'>;
}): string[] {
  const { holds = [], result } = stored;
  return [...holds, ...(result?.holds ?? (result?.full === undefined ? [] : [result.full]))];
}

/** A blob that is known by name before the transaction that stores it. */
export interface JsonBlob {
  sha256: string;
  /** Puts its file on the disk, so that the transaction that stores it afterwards does not wait for that. */
  ready(): Promise<void>;
  /** Stores it with one reference. */
  put(t: Tx): void;
}
export function jsonBlob(
  blobs: BlobStore,
  value: unknown,
  about: { origin: Origin; labels: Labels },
): JsonBlob {
  const data = bytesOf(value);
  const sha256 = sha256Hex(data);
  return {
    sha256,
    async ready() {
      await blobs.put(whole(data), { mediaType: 'application/json', ...about, maxBytes: data.length });
    },
    put(t) {
      blobs.putIn(t, data, { mediaType: 'application/json', ...about });
      blobs.addRef(t, sha256);
    },
  };
}
