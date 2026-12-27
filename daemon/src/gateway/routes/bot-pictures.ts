import type { BlobAnswer, BotPictureRequest } from '@xinu/proto';
import { notePreview } from '../../bots/picture-refs.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Host } from '../../host.ts';
import { takeMediaCopy } from '../../pictures/desk.ts';
import { type RouteInput, mount, switchedOff } from '../../routes.ts';
import { Files } from '../files.ts';
import { Owners } from '../owners.ts';
import { hidden } from '../private.ts';

/** Draw locally without OCR, indexing, a model, or keeping the date returned beside the JPEG. */
export function mountBotPictures(h: Host, folder: string): void {
  const owners = new Owners(() => h);
  const requireUpload = (r: Reader, deviceId: string, blob: string): void => {
    const files = new Files({ r, deviceId, store: h.store, now: h.clock.now() });
    const type = files.uploadType(blob) ?? hidden('file');
    if (!type.startsWith('image/'))
      throw new XinuError('invalid_argument', 'choose a picture', { field: 'blob' });
  };
  mount<RouteInput<BotPictureRequest>, BlobAnswer>('POST /bot-pictures', {
    async prepare({ body: { blob } }, { deviceId }): Promise<BlobAnswer> {
      h.store.readTx((r) => requireUpload(r, deviceId, blob));
      const helper = await owners.port('helper');
      if (helper === null) throw switchedOff('helper');
      const made = await helper.call('media.convert', { blob });
      await takeMediaCopy({ folder, blobs: () => h.port('blobs'), store: () => h.store }, made, blob, 'bot');
      return { sha256: made.blob, size: made.size };
    },
    handle(t, { body: { blob } }, { deviceId }, prepared) {
      requireUpload(t, deviceId, blob);
      const response = prepared as BlobAnswer;
      notePreview(t, deviceId, response.sha256, h.clock.now());
      return { status: 200, response };
    },
  });
}
