import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type Checked, checkChain } from '../audit/chain.ts';
import { importInto } from '../bots/transfer.ts';
import { XinuError, diskError } from '../errors.ts';
import {
  type Look,
  type LookOrder,
  type MadeExport,
  type MakeOrder,
  lookAt,
  makeExport,
} from '../export/make.ts';
import { openDatabase } from '../store/driver-node-sqlite.ts';
import { digestOfLaid } from '../try/laid.ts';
import { sizeToCopy } from '../try/room.ts';
import { type Stripped, stripCopy } from '../try/strip.ts';
import { reasonOf, trouble } from './destination.ts';
import type { KeyBundle } from './recovery-key.ts';
import { type SealedFile, checkTag, openBytes, openFile, sealBytes, sealFile, withTag } from './seal.ts';
import { type CopyFacts, checkCopy, cleanCopy, readFacts } from './snapshot.ts';
import { type Whereabouts, whereaboutsIn } from './whereabouts.ts';

/** What takes processor time in a backup or a restore. It runs in a thread of its own, so that the daemon answers. */
export interface Work {
  /** `keeps`: tables that are in no set and stay all the same. */
  clean(p: { path: string; keeps?: readonly string[] }): CopyFacts;
  seal(p: { from: string; to: string; key: KeyBundle }): Promise<SealedFile>;
  /** A file of `blobs/`, whose name is its digest. */
  sealBlob(p: { from: string; to: string; sha256: string; key: KeyBundle }): Promise<SealedFile>;
  open(p: { from: string; to: string; key: KeyBundle }): Promise<SealedFile>;
  /** With the MAC of our key at its end. */
  sealText(p: { text: string; to: string; key: KeyBundle }): Promise<SealedFile>;
  openText(p: { from: string; key: KeyBundle; most: number }): Promise<string>;
  /** Null when there is no such file. */
  digest(p: { path: string }): Promise<string | null>;
  /** Of files of `blobs/`, those that are not as their names and sizes say. `read`: these are read whole. */
  unsound(p: { dir: string; files: { sha256: string; size: number }[]; read: string[] }): Promise<string[]>;
  /** What the owner knows these files as, from a database that nobody has open. */
  whereabouts(p: { path: string; files: string[] }): Whereabouts[];
  /** Reads a whole database that nobody has open, and every row of its audit log. It changes nothing. */
  examine(p: { path: string }): { facts: CopyFacts; audit: Checked };
  /** What an export of a space would hold, from a copy of the database. */
  lookAtExport(p: LookOrder): Promise<Look>;
  /** The export of the owner, from a cleaned copy. */
  makeExport(p: MakeOrder): Promise<MadeExport>;
  /** Makes `home/` out of its history, with every object read. */
  unpack(p: { pack: string; to: string; commit: string }): Promise<void>;
  /** Takes out of the copy for a try-out what could reach somebody. */
  stripForTry(p: { database: string }): Stripped;
  /** Of the program that was laid for a try-out. It throws for a link that leads out of it. */
  digestLaid(p: { program: string }): string;
  /** What a copy for a try-out takes at most, beside the files of the owner. */
  sizeForTry(p: { root: string; database: string }): number;
}

export const work: Work = {
  clean({ path, keeps }) {
    try {
      return cleanCopy(path, keeps);
    } catch (e) {
      throw reasonOf(e) === 'database_damaged' ? trouble('copy_damaged') : e;
    }
  },
  seal: ({ from, to, key }) => sealFile(from, to, key),
  async sealBlob({ from, to, sha256, key }) {
    const made = await sealFile(from, to, key).catch(async (e: unknown) => {
      // A bad place on the disk fails on reading, and is then no trouble of the file that is written.
      if (!(await isSound(from, sha256))) throw trouble('blob_missing');
      throw e;
    });
    if (made.plainSha256 !== sha256) throw trouble('blob_missing');
    return made;
  },
  open: ({ from, to, key }) => openFile(from, to, key),
  sealText: ({ text, to, key }) => sealBytes(Buffer.from(withTag(text, key)), to, key),
  openText: async ({ from, key, most }) => checkTag(await openBytes(from, key, most), key),
  async digest({ path }) {
    try {
      return await digestOf(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw diskError(e);
    }
  },
  async unsound({ dir, files, read }) {
    const whole = new Set(read);
    const found: string[] = [];
    for (const { sha256, size } of files) {
      const path = join(dir, sha256);
      const right =
        statSync(path, { throwIfNoEntry: false })?.size === size &&
        (!whole.has(sha256) || (await isSound(path, sha256)));
      if (!right) found.push(sha256);
    }
    return found;
  },
  whereabouts({ path, files }) {
    const db = openDatabase(path, { waitMs: 0, readOnly: true });
    try {
      return whereaboutsIn(db, files);
    } finally {
      db.close();
    }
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
  lookAtExport: (p) => lookAt(p),
  makeExport: (p) => makeExport(p),
  unpack: ({ pack, to, commit }) => importInto(to, readFileSync(pack), commit),
  stripForTry: ({ database }) => stripCopy(database),
  digestLaid: ({ program }) => digestOfLaid(program),
  sizeForTry: (p) => sizeToCopy(p),
};

async function digestOf(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const part of createReadStream(path)) hash.update(part as Buffer);
  return hash.digest('hex');
}
/** One that cannot be read at all is as bad as one that says something else. */
const isSound = async (path: string, sha256: string): Promise<boolean> =>
  (await digestOf(path).catch(() => null)) === sha256;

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
