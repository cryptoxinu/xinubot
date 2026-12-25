import type { BlobAnswer, JoinBlobs } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { type BlobStore, MAX_BLOB_BYTES } from '../../store/blobs.ts';
import { Files, UNKNOWN_TYPE, letGoOf, mediaTypeOf, noteUpload } from '../files.ts';
import { type Parts } from '../parts.ts';
import { hidden } from '../private.ts';

async function* inOrder(blobs: BlobStore, parts: readonly string[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) yield* blobs.open(part);
}

/**
 * A large file comes in parts, each an upload of its own, so that after a cut only the missing ones come again. This
 * puts them together. A repeat after a lost answer finds the file there, and the parts are gone with the first time: a
 * purge of the file would not know them.
 */
export function mountBlobs(p: Parts): void {
  const h = p.host;
  mount<RouteInput<JoinBlobs>, BlobAnswer>('POST /blobs/join', {
    async prepare({ body: { sha256, parts } }, c) {
      const { store, clock } = h();
      const blobs = h().port('blobs');
      const size = store.readTx((r) => {
        const files = new Files({ store, r, deviceId: c.deviceId, now: clock.now() });
        const sizeOf = (sha: string): number | null => {
          const row = r.prepare('SELECT size FROM blobs WHERE sha256 = ?').get([sha]);
          return files.isOwn(sha) && row !== undefined ? Number(row['size']) : null;
        };
        const whole = sizeOf(sha256);
        if (whole !== null) return whole;
        const sizes = parts.map((part) => sizeOf(part) ?? hidden('file'));
        if (sizes.reduce((a, b) => a + b, 0) > MAX_BLOB_BYTES)
          throw new XinuError('invalid_argument', `the file is larger than ${MAX_BLOB_BYTES} bytes`, {
            maxBytes: MAX_BLOB_BYTES,
          });
        return null;
      });
      if (size !== null) return size;
      const made = await blobs.put(inOrder(blobs, parts), {
        ...{ mediaType: UNKNOWN_TYPE, origin: 'owner', maxBytes: MAX_BLOB_BYTES },
        labels: { spaces: [], private: false, untrusted: true, privateSources: [] },
      });
      if (made.sha256 !== sha256)
        throw new XinuError('invalid_argument', 'the parts do not make the file that was named');
      return made.size;
    },
    handle(t, { body: { sha256, parts, mediaType } }, c, prepared) {
      const { clock } = h();
      noteUpload(t, { deviceId: c.deviceId, sha256, mediaType: mediaTypeOf(mediaType), at: clock.now() });
      const free = new Set(
        letGoOf(
          t,
          c.deviceId,
          parts.filter((part) => part !== sha256),
        ),
      );
      if (free.size > 0)
        h()
          .port('blobs')
          .erase(t, (sha) => free.has(sha));
      return { status: 201, response: { sha256, size: prepared as number } };
    },
  });
}
