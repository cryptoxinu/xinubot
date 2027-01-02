import type { TestContext } from 'node:test';
import type { Labels, Origin } from '@xinu/proto';
import { type DocumentsOptions, documentsModule } from '../../../src/documents/module.ts';
import { noteFiles } from '../../../src/store/file-records.ts';
import type { Quarantined } from '../../../src/tools/files/outside.ts';
import { type CoreTools, coreTools } from '../../support/core-tools.ts';
import { NO_LABELS } from '../../support/temp-store.ts';
import { PlainRunner } from './runner.ts';

export interface DocumentTools extends CoreTools {
  runner: PlainRunner;
  /** Puts a file into the store, as one that came with a message. Gives its digest. */
  sent(bytes: Uint8Array, o?: { origin?: Origin; labels?: Labels }): Promise<string>;
  /** `sent`, and a conversation of this space knows it as this. */
  known(bytes: Uint8Array, o?: { origin?: Origin; labels?: Labels; space?: string }): Promise<string>;
}

/** The file tools and those for documents as the daemon runs them, with a plain child in the place of the sandbox. */
export async function documentTools(
  t: TestContext,
  { quarantined, ...o }: Pick<DocumentsOptions, 'search' | 'places'> & { quarantined?: Quarantined } = {},
): Promise<DocumentTools> {
  const runner = new PlainRunner();
  const x = await coreTools(t, {
    canary: () => Promise.resolve([]),
    ...(quarantined === undefined ? {} : { quarantined }),
    more: (folder) => [documentsModule({ folder, sandbox: runner, ...o })],
  });
  const sent: DocumentTools['sent'] = async (bytes, { origin = 'owner', labels = NO_LABELS } = {}) => {
    const { sha256 } = await x.p.port('blobs').put(
      // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
      (async function* () {
        yield bytes;
      })(),
      { origin, labels, mediaType: 'application/octet-stream', maxBytes: 10e6 },
    );
    return sha256;
  };
  let n = 0;
  const known: DocumentTools['known'] = async (bytes, { space = 'work', ...o } = {}) => {
    const file = await sent(bytes, o);
    const at = { holder: `step ${++n}`, threadId: x.p.thread(space), files: [file] };
    x.p.tx((tx) => noteFiles(tx, { ...at, origin: o.origin ?? 'owner', labels: o.labels ?? NO_LABELS }));
    return file;
  };
  // `x` has getters, which a copy would lose.
  return Object.assign(x, { runner, sent, known });
}
