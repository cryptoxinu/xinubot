import type { Host } from '../../src/host.ts';
import type { Pictures } from '../../src/pictures/types.ts';
import { readBlob } from '../../src/tools/stored.ts';

/** Pictures for the tests of the model layer and the loop: a model sees each of them, as it came. */
export function openEyes(h: Pick<Host, 'port'>, more: Partial<Pictures> = {}): Pictures {
  const copy = { width: 1, height: 1 };
  return {
    modelCopy: (blob) => Promise.resolve({ blob, ...copy }),
    note: () => Promise.resolve({ pending: true }),
    seeing: () => Promise.resolve({ none: 'no_model' }),
    chosen: () => null,
    attachmentNote: () => '',
    admit: (pictures) => Promise.resolve(new Set(pictures.map((p) => p.blob))),
    claim: (blobs) => new Set(blobs),
    sent: () => undefined,
    described: () => undefined,
    isDescribed: () => false,
    pageTexts: () => ({}),
    glimpse: () => Promise.resolve({ none: 'nobody looks here' }),
    async open(blob) {
      return { bytes: await readBlob(h.port('blobs'), blob), mediaType: 'image/png' };
    },
    ...more,
  };
}
