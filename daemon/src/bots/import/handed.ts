import type { JsonObject } from '@xinu/proto';
import type { BlobStore, Tx } from '../../store/index.ts';

/** What was handed over for an import, and what this program has written beside it. It stands in a file of its own. */
export interface Handed {
  input: JsonObject;
  deviceId: string;
  more?: JsonObject;
}

/** With a reference. It gives the digest of the file. */
export function putInput(
  t: Tx,
  blobs: Pick<BlobStore, 'addRef' | 'putIn'>,
  { input, deviceId, more = {} }: Handed,
): string {
  const kept = { input, deviceId, ...(Object.keys(more).length === 0 ? {} : { more }) };
  const { sha256 } = blobs.putIn(t, Buffer.from(JSON.stringify(kept)), {
    ...{ mediaType: 'application/json', origin: 'imported' },
    labels: { spaces: [], private: true, untrusted: true, privateSources: [] },
  });
  blobs.addRef(t, sha256);
  return sha256;
}

/** Null: it cannot be read any more. */
export function handedIn(blobs: Pick<BlobStore, 'readNow'>, sha256: string): Handed | null {
  try {
    const bytes = blobs.readNow(sha256);
    return bytes === null ? null : (JSON.parse(Buffer.from(bytes).toString('utf8')) as Handed);
  } catch {
    return null;
  }
}

/** What was handed over for it, with the name of the folder and of the device, goes. */
export function forgetInput(t: Tx, blobs: Pick<BlobStore, 'dropNow'>, id: string): void {
  const blob = t.prepare('SELECT source_blob FROM imports WHERE id = ?').get([id])?.['source_blob'];
  if (typeof blob !== 'string') return;
  t.prepare('UPDATE imports SET source_blob = NULL WHERE id = ?').run([id]);
  blobs.dropNow(t, blob);
}
