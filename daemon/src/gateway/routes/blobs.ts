import { createHash } from 'node:crypto';
import type { BlobAnswer, JoinBlobs } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { type BlobStore, MAX_BLOB_BYTES } from '../../store/blobs.ts';
import { Files, UNKNOWN_TYPE, eraseAll, letGoOf, mediaTypeOf, noteUpload } from '../files.ts';
import { type Parts } from '../parts.ts';
import { hidden } from '../private.ts';

/** From disk to disk, a piece at a time. Ends in an error when they do not make the file, which then never has a name. */
async function* joined(
  blobs: Pick<BlobStore, 'open'>,
  { parts, sha256, size }: JoinBlobs,
): AsyncGenerator<Uint8Array> {
  const hash = createHash('sha256');
  let sent = 0;
  for (const part of parts)
    for await (const chunk of blobs.open(part)) {
      hash.update(chunk);
      sent += chunk.byteLength;
      yield chunk;
    }
  if (sent !== size || hash.digest('hex') !== sha256)
    throw new XinuError('invalid_argument', 'the parts do not make the file that was named');
}

/**
 * A large file comes in parts, so that after a cut only the missing ones come again. This puts them together. A repeat
 * after a lost answer finds the file there, and the parts are gone with the first time.
 */
export function mountBlobs(p: Parts): void {
  const h = p.host;
  mount<RouteInput<JoinBlobs>, BlobAnswer>('POST /blobs/join', {
    async prepare({ body }, c) {
      const { store, clock } = h();
      const blobs = h().port('blobs');
      const isThere = store.readTx((r) => {
        const files = new Files({ store, r, deviceId: c.deviceId, now: clock.now() });
        const sizeOf = (sha: string): number | null => {
          const row = r.prepare('SELECT size FROM blobs WHERE sha256 = ?').get([sha]);
          return row === undefined ? null : Number(row['size']);
        };
        if (files.own(body.sha256) === 'file' && sizeOf(body.sha256) === body.size) return true;
        const sizes = body.parts.map(
          (part) => (files.own(part) === null ? null : sizeOf(part)) ?? hidden('file'),
        );
        if (body.size > MAX_BLOB_BYTES)
          throw new XinuError('invalid_argument', `the file is larger than ${MAX_BLOB_BYTES} bytes`, {
            maxBytes: MAX_BLOB_BYTES,
          });
        if (sizes.reduce((a, b) => a + b, 0) !== body.size)
          throw new XinuError('invalid_argument', 'the parts do not have the length of the file');
        return false;
      });
      if (isThere) return;
      await blobs.put(joined(blobs, body), {
        ...{ mediaType: UNKNOWN_TYPE, origin: 'owner', maxBytes: MAX_BLOB_BYTES },
        labels: { spaces: [], private: false, untrusted: true, privateSources: [] },
      });
    },
    handle(t, { body: { sha256, size, parts, mediaType } }, c) {
      const at = h().clock.now();
      noteUpload(t, { deviceId: c.deviceId, sha256, mediaType: mediaTypeOf(mediaType), at });
      eraseAll(h().port('blobs'), t, letGoOf(t, c.deviceId, parts));
      return { status: 201, response: { sha256, size } };
    },
  });
}
