import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { type Checked, checkChain } from '../audit/chain.ts';
import { importInto } from '../bots/transfer.ts';
import { XinuError, diskError } from '../errors.ts';
import { openDatabase } from '../store/driver-node-sqlite.ts';
import { trouble } from './destination.ts';
import type { KeyBundle } from './recovery-key.ts';
import { type SealedFile, checkTag, openBytes, openFile, sealBytes, sealFile, withTag } from './seal.ts';
import { type CopyFacts, checkCopy, cleanCopy, readFacts } from './snapshot.ts';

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
  /** Null when there is no such file. */
  digest(p: { path: string }): Promise<string | null>;
  /** Reads a whole database that nobody has open, and every row of its audit log. It changes nothing. */
  examine(p: { path: string }): { facts: CopyFacts; audit: Checked };
  /** Makes `home/` out of its history, with every object read. */
  unpack(p: { pack: string; to: string; commit: string }): Promise<void>;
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
  async digest({ path }) {
    const hash = createHash('sha256');
    try {
      for await (const part of createReadStream(path)) hash.update(part as Buffer);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw diskError(e);
    }
    return hash.digest('hex');
  },
  examine({ path }) {
    const db = openDatabase(path, { waitMs: 0, readOnly: true });
    try {
      checkCopy(db);
      const facts = readFacts(db);
      return { facts, audit: checkChain(db, 1, facts.auditHead.n === 0 ? null : facts.auditHead) };
    } finally {
      db.close();
    }
  },
  unpack: ({ pack, to, commit }) => importInto(to, readFileSync(pack), commit),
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
    return {
      id,
      error: { message: typeof code === 'string' ? code : e instanceof Error ? e.name : 'unknown' },
    };
  }
}
