import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import type { CloudAccount, CloudFile, CloudFiles, Content } from '../../connections/files/types.ts';
import type { NamedFile } from '../../connections/files/which.ts';
import { sourceRef } from '../../connections/registry.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Known } from '../../tools/files/parts.ts';
import { NONE } from '../../tools/labels.ts';
import type { ToolContext } from '../../tools/types.ts';
import { type DocFile, madeFile } from '../files.ts';
import type { OnlineEdit } from '../journal.ts';

/** What an account holds is private, and others may have written it. */
export const onlineKnown = (a: CloudAccount, fileId: string): Known => ({
  origin: 'untrusted',
  labels: {
    ...{ ...NONE, spaces: [a.space], private: true, untrusted: true },
    privateSources: [sourceRef(a.id, fileId)],
  },
});

/** How a file online is named to a bot, so that it can give the same again. */
export interface OnlinePlace {
  account: string;
  fileId: string;
}
/** A file at a service as it was at one moment. */
export interface OnlineFile extends DocFile {
  online: OnlinePlace;
  account: CloudAccount & { label: string };
  file: CloudFile;
  tag: string;
  bytes: Buffer;
}

/** The sheet on which an edit was planned, as it was then. */
export type Base = Pick<DocFile, 'name' | 'form' | 'copy' | 'knownOf'>;
/** The same once more after a stop, out of what was written down before the edit went out. */
export function baseOf(e: OnlineEdit, bytes: Uint8Array): Base | null {
  if (e.base === undefined) return null;
  const known = onlineKnown({ id: e.account, space: e.space }, e.fileId);
  return { ...madeFile(e.base.name, bytes), ...e.base, knownOf: () => Promise.resolve(known) };
}

const MB = 1024 * 1024;
const MOST = { count: 8, bytes: 64 * MB, ms: 2 * 60 * 60_000 };

/**
 * The sheets that were read last, as a bot saw them. An edit is planned on what it saw, and a service has no old version
 * to give. They lie in memory alone: after a restart the bot reads again.
 */
export class Snapshots {
  readonly #clock: Clock;
  readonly #kept = new Map<string, { file: OnlineFile; at: number }>();
  constructor(clock: Clock) {
    this.#clock = clock;
  }
  put(file: OnlineFile): void {
    const key = keyOf(file.online, file.tag);
    this.#kept.delete(key);
    this.#kept.set(key, { file, at: this.#clock.elapsed() });
    this.tidy();
  }
  get(place: OnlinePlace, tag: string): OnlineFile | null {
    this.tidy();
    return this.#kept.get(keyOf(place, tag))?.file ?? null;
  }
  tidy(): void {
    let [n, bytes] = [0, 0];
    for (const [key, { file, at }] of [...this.#kept].reverse()) {
      n += 1;
      bytes += file.bytes.length;
      const isOver = n > 1 && (n > MOST.count || bytes > MOST.bytes);
      if (isOver || this.#clock.elapsed() - at > MOST.ms) this.#kept.delete(key);
    }
  }
}
const keyOf = (p: OnlinePlace, tag: string): string => `${p.account}/${p.fileId}/${tag}`;

const named = (f: CloudFile, { suffix = '' }: Content): string =>
  f.name === '' ? `the file${suffix}` : `${f.name}${suffix}`;

/** Reads a file at a service afresh. No reader of ours is waited for meanwhile, so a slow line holds nobody else up. */
export async function onlineFile(
  cloud: CloudFiles | null,
  given: NamedFile,
  ctx: Pick<ToolContext, 'space' | 'runId' | 'signal'>,
): Promise<OnlineFile> {
  if (cloud === null)
    throw new XinuError(
      'unsupported',
      'files of Google Drive and OneDrive cannot be opened while accounts are off',
      { notYet: 'accounts' },
    );
  const { account, file } = await cloud.locate(ctx.space, given, ctx.signal);
  return contentOf(cloud, account, file, ctx);
}
export async function contentOf(
  cloud: CloudFiles,
  account: CloudAccount & { label: string },
  file: CloudFile,
  ctx: { runId?: string; signal: AbortSignal },
): Promise<OnlineFile> {
  const { signal, runId } = ctx;
  const got = await cloud.read(account, file, { signal, ...(runId === undefined ? {} : { runId }) });
  const { bytes, form } = got;
  const tag = createHash('sha256').update(bytes).digest('hex');
  const known = onlineKnown(account, file.fileId);
  return {
    ...{ name: named(file, got), account, file, tag, bytes },
    online: { account: account.id, fileId: file.fileId },
    ...(form === undefined ? {} : { form }),
    copy: async (to) => {
      await writeFile(to, bytes, { flag: 'wx', mode: 0o600 });
      return { tag, size: bytes.length };
    },
    knownOf: () => Promise.resolve(known),
    // Nothing of it goes into the search: it changes there at any time, and nobody tells us.
    reference: () => null,
  };
}
