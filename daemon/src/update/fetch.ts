import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { join } from 'node:path';
import { type FileHandle, open, rename, rm, stat, statfs } from 'node:fs/promises';
import type { ReleaseEntry } from '@xinu/proto';
import { XinuError, diskError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Http } from '../web/http.ts';
import { because, readRelease } from './release.ts';

const MANIFEST = 'release.json';
export const IMAGE = 'Xinu-Host.dmg';
/** The attestation that the release workflow lays beside the image. */
export const PROOF = `${IMAGE}.sigstore.json`;
const MOST_TEXT = 1024 * 1024;
/** The desk writes the same size. GitHub serves raw files up to 100 MB. */
export const PART_BYTES = 32 * 1024 ** 2;
const TEXT_MS = 30_000;
/** Of the whole image, on the slowest line that somebody still uses. The word of the owner counts for a day. */
const IMAGE_MS = 12 * 60 * 60 * 1000;
/** So long without a byte, and the line is dead. */
const SILENT_MS = 2 * 60 * 1000;

export const isRepository = (text: string): boolean => /^[\w-][\w.-]{0,99}\/[\w-][\w.-]{0,91}$/.test(text);

/** Provisioned once in this account, outside backups and the rollback copy. Absence keeps the feed off. */
export async function readerIn(root: string): Promise<string> {
  const file = await open(
    join(root, 'run', 'update-reader'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o077) !== 0 ||
      info.nlink !== 1 ||
      info.size > 512
    )
      throw because('not_reached');
    const value = (await file.readFile('utf8')).trim();
    if (!/^[A-Za-z0-9_]{16,512}$/.test(value)) throw because('not_reached');
    return value;
  } finally {
    await file.close();
  }
}

export interface Releases {
  /** The newest one. One reader per installation. `asked`: the owner has the page open. */
  newest(repository: string, signal: AbortSignal, asked: boolean): Promise<ReleaseEntry | null>;
  proof(repository: string, r: Pick<ReleaseEntry, 'version'>, signal: AbortSignal): Promise<string>;
  /** Writes the image to `to`, whole and with the digest of the release, or not at all. One that is there is not asked for. */
  image(repository: string, r: ReleaseEntry, to: string, signal: AbortSignal): Promise<void>;
}

export function releasesOver(
  http: Pick<Http, 'ask'>,
  clock: Pick<Clock, 'setTimer'>,
  reader: () => Promise<string>,
): Releases {
  const get = async (
    repository: string,
    file: string,
    /** `signed`: a pause does not stand in its way, as the owner has just asked for it. */
    o: { signal: AbortSignal; totalMs: number; maxBytes: number; signed: boolean; into?: Into },
  ): Promise<Buffer> => {
    if (!isRepository(repository)) throw because('no_release');
    const url = new URL(`https://api.github.com/repos/${repository}-updates/contents/${file}?ref=main`);
    const key = await reader().catch(() => {
      throw because('not_reached');
    });
    // Never forward the credential to storage, a renamed repository or a server named by an offer.
    const got = await http.ask({
      ...{ url, signal: o.signal, totalMs: o.totalMs, maxBytes: o.maxBytes },
      asker: { credentialId: '' },
      headers: {
        'accept-encoding': 'identity',
        accept: 'application/vnd.github.raw+json',
        authorization: `Bearer ${key}`,
        'cache-control': 'no-cache',
      },
      ...(o.signed ? { whilePaused: true as const } : {}),
      ...(o.into === undefined ? {} : { into: o.into }),
      wants: (status) => status === 200,
    });
    if ([502, 503, 504].includes(got.status))
      throw new XinuError('timeout', 'The update service is temporarily unavailable.');
    if (got.status === 404 && file.endsWith(PROOF)) throw because('withdrawn');
    if (got.status !== 200) throw because(got.status === 404 ? 'no_release' : 'not_reached');
    return got.body;
  };
  const text = (b: Buffer): string => b.toString('utf8');
  return {
    newest: async (repository, signal, asked) => {
      const contents = text(
        await get(repository, MANIFEST, { signal, totalMs: TEXT_MS, maxBytes: MOST_TEXT, signed: asked }),
      );
      return contents === 'null' ? null : readRelease(contents);
    },
    proof: async (repository, r, signal) =>
      text(
        await get(repository, `mac-v${r.version}/${PROOF}`, {
          ...{ signal, totalMs: TEXT_MS, maxBytes: MOST_TEXT, signed: true },
        }),
      ),
    image: (repository, r, to, signal) =>
      whole(to, r, async (into) => {
        const silent = new AbortController();
        const watch = (): { cancel(): void } => clock.setTimer(SILENT_MS, () => silent.abort());
        let timer = watch();
        try {
          const limit = clock.setTimer(IMAGE_MS, () => silent.abort());
          try {
            for (let offset = 0; offset < r.size; offset += PART_BYTES) {
              await get(repository, `mac-v${r.version}/${IMAGE}.${offset / PART_BYTES}`, {
                ...{ signal: AbortSignal.any([signal, silent.signal]), totalMs: IMAGE_MS },
                ...{ maxBytes: Math.min(PART_BYTES, r.size - offset), signed: true },
                into: async (part) => {
                  timer.cancel();
                  await into(part);
                  timer = watch();
                },
              });
            }
          } finally {
            limit.cancel();
          }
        } finally {
          timer.cancel();
        }
      }),
  };
}
type Into = (part: Buffer) => Promise<void>;

/** A file under another name until its size and digest are right and it is on the disk. */
async function whole(to: string, r: ReleaseEntry, load: (into: Into) => Promise<unknown>): Promise<void> {
  if (await isThere(to, r)) return;
  const part = `${to}.part`;
  let file: FileHandle | null = null;
  try {
    await rm(part, { force: true });
    file = await open(part, 'wx', 0o600);
    const f = file;
    const hash = createHash('sha256');
    let size = 0;
    await load(async (bytes) => {
      hash.update(bytes);
      size += bytes.length;
      await f.writeFile(bytes);
    });
    // The line broke off, or the file there is not whole. Nobody has laid another one there for that.
    if (size < r.size) throw because('not_reached');
    if (hash.digest('hex') !== r.sha256) throw because('wrong_digest', 'bad_signature');
    await file.sync();
    await file.close();
    file = null;
    await rename(part, to);
  } catch (e) {
    await file?.close().catch(() => undefined);
    await rm(part, { force: true });
    // More bytes than were signed for: whatever comes after them, it is another file.
    if (e instanceof XinuError && e.code === 'unsupported') throw because('wrong_digest', 'bad_signature');
    throw diskError(e);
  }
}

/** An earlier try has brought it, and nobody has touched it since. */
async function isThere(path: string, r: ReleaseEntry): Promise<boolean> {
  try {
    if ((await stat(path)).size !== r.size) return false;
    const hash = createHash('sha256');
    for await (const part of createReadStream(path)) hash.update(part as Buffer);
    return hash.digest('hex') === r.sha256;
  } catch {
    return false;
  }
}

export async function freeBytes(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
}
