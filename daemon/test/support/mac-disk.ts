import type { HelperMethod, HelperParams, HelperResults } from '@xinu/proto';
import type { Helper } from '../../src/helper/client.ts';
import type { VolumeReader } from '../../src/tools/files/local-volume.ts';
import type { Publication } from '../../src/tools/files/safe-write.ts';
import { swapFiles } from './swap-files.ts';

/** A Mac with one disk, which every file lies on. */
export const oneDisk = (kind = 'apfs', about = 'local, journaled'): VolumeReader => ({
  list: () => Promise.resolve(`/dev/disk3s1 on / (${kind}, ${about})`),
  deviceOf: () => Promise.resolve(1),
});

type Fixed = {
  [M in HelperMethod]?: (params: HelperParams[M]) => HelperResults[M] | Promise<HelperResults[M]>;
};
/** What the file tools ask Xinu Host. Every place is the owner's alone unless a test says otherwise. */
export function hostOfFiles(more: Fixed = {}): Pick<Helper, 'call'> {
  const does: Fixed = {
    'system.file_place': () => ({ shared: false, othersRead: false }),
    'system.file_publish': (p: Publication) => {
      swapFiles(p);
      return { ok: true };
    },
    ...more,
  };
  return {
    call: async (method, params) => {
      const answer = does[method] as ((p: unknown) => unknown) | undefined;
      if (answer === undefined) throw new Error(`no answer to ${method}`);
      return (await answer(params)) as HelperResults[typeof method];
    },
  };
}
