import { XinuError } from '../errors.ts';
import { trouble } from './destination.ts';
import type { KeyBundle } from './recovery-key.ts';
import { type SealedFile, checkTag, openBytes, openFile, sealBytes, sealFile, withTag } from './seal.ts';
import { type CopyFacts, cleanCopy } from './snapshot.ts';

/** What takes processor time in a backup or a restore. It runs in a thread of its own, so that the daemon answers. */
export interface Work {
  clean(p: { path: string }): CopyFacts;
  seal(p: { from: string; to: string; key: KeyBundle }): Promise<SealedFile>;
  /** A file of `blobs/`, whose name is its digest. */
  sealBlob(p: { from: string; to: string; sha256: string; key: KeyBundle }): Promise<SealedFile>;
  open(p: { from: string; to: string; key: KeyBundle }): Promise<SealedFile>;
  /** With the MAC of our key at its end. */
  sealText(p: { text: string; to: string; key: KeyBundle }): Promise<SealedFile>;
  openText(p: { from: string; key: KeyBundle; most: number }): Promise<string>;
}

export const work: Work = {
  clean: ({ path }) => cleanCopy(path),
  seal: ({ from, to, key }) => sealFile(from, to, key),
  async sealBlob({ from, to, sha256, key }) {
    const made = await sealFile(from, to, key).catch((e: unknown) => {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw trouble('blob_missing');
      throw e;
    });
    if (made.plainSha256 !== sha256) throw trouble('blob_missing');
    return made;
  },
  open: ({ from, to, key }) => openFile(from, to, key),
  sealText: ({ text, to, key }) => sealBytes(Buffer.from(withTag(text, key)), to, key),
  openText: async ({ from, key, most }) => checkTag(await openBytes(from, key, most), key),
};

export type WorkName = keyof Work;
export type WorkArgs<N extends WorkName> = Parameters<Work[N]>[0];
export type WorkResult<N extends WorkName> = Awaited<ReturnType<Work[N]>>;

export interface Order {
  id: number;
  name: WorkName;
  args: unknown;
}
export type Outcome =
  | { id: number; value: unknown }
  | { id: number; error: { code?: XinuError['code']; message: string; details?: XinuError['details'] } };

export async function carryOut({ id, name, args }: Order): Promise<Outcome> {
  try {
    return { id, value: await (work[name] as (p: never) => unknown)(args as never) };
  } catch (e) {
    if (e instanceof XinuError)
      return { id, error: { code: e.code, message: e.message, details: e.details } };
    // The message can hold a path of the owner's; the kind says enough.
    const code = (e as { code?: unknown } | null)?.code;
    return { id, error: { message: typeof code === 'string' ? code : 'unknown' } };
  }
}
