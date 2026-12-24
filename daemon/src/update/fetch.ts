import { createHash } from 'node:crypto';
import { type FileHandle, open, rename, rm, statfs } from 'node:fs/promises';
import type { ReleaseEntry } from '@xinu/proto';
import { XinuError, diskError } from '../errors.ts';
import type { Http } from '../web/http.ts';
import { because, readRelease } from './release.ts';

const MANIFEST = 'release.json';
export const IMAGE = 'Xinu-Host.dmg';
/** The attestation that the release workflow lays beside the image. */
export const PROOF = `${IMAGE}.sigstore.json`;
const MOST_TEXT = 1024 * 1024;
const MOST_STEPS = 5;
const TEXT_MS = 30_000;
const IMAGE_MS = 60 * 60 * 1000;

/** Where the files of a release lie: GitHub itself, and the stores that it sends a download to. */
const isOurs = (u: URL): boolean =>
  u.protocol === 'https:' &&
  u.port === '' &&
  u.username === '' &&
  (u.hostname === 'github.com' || u.hostname.endsWith('.githubusercontent.com'));

export const isRepository = (text: string): boolean => /^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(text);

export interface Releases {
  /** The newest one. It says who asks as little as any reader of a web page does. */
  newest(repository: string, signal: AbortSignal): Promise<ReleaseEntry>;
  proof(repository: string, r: ReleaseEntry, signal: AbortSignal): Promise<string>;
  /** Writes the image to `to`, whole and with the digest of the release, or not at all. */
  image(repository: string, r: ReleaseEntry, to: string, signal: AbortSignal): Promise<void>;
}

export function releasesOver(http: Pick<Http, 'ask'>): Releases {
  const get = async (
    from: string,
    o: { signal: AbortSignal; totalMs: number; maxBytes: number; signed: boolean; into?: Into },
  ): Promise<Buffer> => {
    let url = new URL(from);
    for (let step = 0; step <= MOST_STEPS; step += 1) {
      if (!isOurs(url)) throw because('not_reached');
      let moved: string | undefined;
      const got = await http.ask({
        ...{ url, signal: o.signal, totalMs: o.totalMs, maxBytes: o.maxBytes },
        asker: { credentialId: '' },
        // Bytes as they lie there: their number is the one that was signed.
        headers: { 'accept-encoding': 'identity', accept: '*/*' },
        ...(o.signed ? { whilePaused: true as const } : {}),
        ...(o.into === undefined ? {} : { into: o.into }),
        wants(status, headers) {
          if (status >= 300 && status < 400) moved = headers.location;
          return status === 200;
        },
      });
      if (got.status === 200) return got.body;
      const next = moved === undefined ? null : URL.parse(moved, url.href);
      if (next === null) throw because(got.status === 404 ? 'no_release' : 'not_reached');
      url = next;
    }
    throw because('not_reached');
  };
  const at = (repository: string, r: ReleaseEntry, file: string): string =>
    `https://github.com/${repository}/releases/download/mac-v${r.version}/${file}`;
  const text = (b: Buffer): string => b.toString('utf8');
  return {
    newest: async (repository, signal) =>
      readRelease(
        text(
          await get(`https://github.com/${repository}/releases/latest/download/${MANIFEST}`, {
            ...{ signal, totalMs: TEXT_MS, maxBytes: MOST_TEXT, signed: false },
          }),
        ),
      ),
    proof: async (repository, r, signal) =>
      text(
        await get(at(repository, r, PROOF), {
          ...{ signal, totalMs: TEXT_MS, maxBytes: MOST_TEXT, signed: true },
        }),
      ),
    image: (repository, r, to, signal) =>
      whole(to, r, (into) =>
        get(at(repository, r, IMAGE), { signal, totalMs: IMAGE_MS, maxBytes: r.size, signed: true, into }),
      ),
  };
}
type Into = (part: Buffer) => Promise<void>;

/** A file under another name until its size and digest are right and it is on the disk. */
async function whole(to: string, r: ReleaseEntry, load: (into: Into) => Promise<unknown>): Promise<void> {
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
    if (size !== r.size || hash.digest('hex') !== r.sha256) throw because('wrong_digest', 'bad_signature');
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

export async function freeBytes(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
}
