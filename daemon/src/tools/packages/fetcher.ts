import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { arch } from 'node:os';
import { join } from 'node:path';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Http } from '../../web/http.ts';
import { NPM_SOURCE, npmFile, npmTree } from './npm.ts';
import { PIP_SOURCE, pipFile, pipList, pipSet } from './pip.ts';
import type { PythonHere } from './python-mac.ts';
import { type ApprovedPackage, type Choosing, type Coming, type Wanted, cannot } from './types.ts';

const LIST_BYTES = 80_000_000;
const LIST_MS = 60_000;
const FILE_BYTES = 150_000_000;
const ALL_BYTES = 600_000_000;
const FILE_MS = 5 * 60_000;
const IDLE_MS = 30_000;
const AT_ONCE = 8;

/** For whom it is, and what ends it. */
export interface For {
  signal: AbortSignal;
  runId: string;
}

/** The file beside the packages of npm that says where each one goes. Its reader is `npm-install.ts`, in the sandbox. */
export const TREE = 'tree.json';
export interface TreeEntry {
  file: string;
  name: string;
  version: string;
  at: string[];
}

/**
 * Brings the packages that the owner approved (CHANGES 423). Two steps with the owner's yes between them: `resolve` reads
 * what would come, and `fetch` takes the files that stand in the approved action, by their digests. No job and no model
 * is on either way, and no job ever gets a way to a source.
 */
export class PackageFetcher {
  readonly #http: Http;
  readonly #clock: Clock;

  constructor(o: { http: Http; clock: Clock }) {
    this.#http = o.http;
    this.#clock = o.clock;
  }

  async resolve(
    wanted: readonly Wanted[],
    o: For & { has: Choosing['has']; python: PythonHere | null },
  ): Promise<Coming> {
    const turn = inTurns(AT_ONCE);
    const choosing: Choosing = {
      ...{ now: this.#clock.now(), has: o.has },
      read: (url, accept) => turn(() => this.#list(url, accept, o)),
    };
    const [npm, pip] = [wanted.filter((w) => w.manager === 'npm'), wanted.filter((w) => w.manager === 'pip')];
    const all: Coming[] = [];
    if (npm.length > 0)
      all.push(await npmTree(npm, { ...choosing, platform: { os: 'darwin', cpu: arch() } }));
    if (pip.length > 0) {
      if (o.python === null)
        throw cannot('there is no Python on this Mac, so nothing can be installed for it');
      all.push(await pipSet(pip, { ...choosing, python: o.python }));
    }
    return { packages: all.flatMap((x) => x.packages), young: all.flatMap((x) => x.young) };
  }

  /** Puts the files into `folder`, which must not be there yet. When one is not what was approved, none stays. */
  async fetch(approved: readonly ApprovedPackage[], folder: string, o: For): Promise<void> {
    mkdirSync(folder, { mode: 0o700 });
    const over = new AbortController();
    const signal = AbortSignal.any([o.signal, over.signal]);
    const turn = inTurns(AT_ONCE);
    const room = { left: ALL_BYTES };
    // In the order in which they went wrong. After the first the others only end because of it, and say no more than that.
    const failed: unknown[] = [];
    try {
      for (const family of ['npm', 'pip'] as const) mkdirSync(join(folder, family), { mode: 0o700 });
      const all = approved.map((p, i) =>
        turn(async () => {
          signal.throwIfAborted();
          return p.manager === 'npm'
            ? await this.#npm(p, folder, `${i}.tgz`, room, { ...o, signal })
            : await this.#pip(p, folder, room, { ...o, signal });
        }).catch((e: unknown) => {
          failed.push(e);
          over.abort();
          throw e;
        }),
      );
      // Every one has ended before the folder goes, so that none writes into it later.
      const ends = await Promise.allSettled(all);
      if (failed.length > 0)
        throw (o.signal.aborted ? failed.find((e) => e instanceof XinuError) : undefined) ?? failed[0];
      const tree = ends.flatMap((e) => (e.status === 'fulfilled' && e.value !== null ? [e.value] : []));
      writeFileSync(join(folder, 'npm', TREE), JSON.stringify(tree), { mode: 0o400 });
    } catch (e) {
      rmSync(folder, { recursive: true, force: true });
      throw e;
    }
  }

  async #npm(p: ApprovedPackage, folder: string, file: string, room: Room, o: For): Promise<TreeEntry> {
    if (p.source !== NPM_SOURCE) throw notApproved(p);
    await this.#file(npmFile(p), p, join(folder, 'npm', file), room, o);
    return { file, name: p.name, version: p.version, at: p.at ?? [] };
  }
  async #pip(p: ApprovedPackage, folder: string, room: Room, o: For): Promise<null> {
    if (p.source !== PIP_SOURCE) throw notApproved(p);
    const found = pipFile(await this.#list(pipList.url(p.name), pipList.accept, o), p);
    if (found === null) throw notApproved(p);
    await this.#file(found.url, p, join(folder, 'pip', found.file), room, o);
    return null;
  }

  async #list(url: URL, accept: string, o: For): Promise<unknown> {
    const got = await this.#http.ask({
      ...{ url, signal: o.signal, headers: { accept }, totalMs: LIST_MS, maxBytes: LIST_BYTES },
      asker: { credentialId: 'packages', runId: o.runId },
    });
    if (got.status === 404) return null;
    if (got.status !== 200) throw silent(url, got.status);
    try {
      return JSON.parse(got.body.toString('utf8')) as unknown;
    } catch {
      throw silent(url, got.status);
    }
  }

  /** Writes it to the disk as it comes, and looks at the digest before anybody may read it. */
  async #file(url: URL, p: ApprovedPackage, to: string, room: Room, o: For): Promise<void> {
    const [, kind, wanted] = /^(sha256|sha512)-(.+)$/.exec(p.integrity) ?? [];
    if (kind === undefined) throw notApproved(p);
    const digest = createHash(kind);
    let file: FileHandle | null = null;
    try {
      file = await open(to, 'wx', 0o400);
      const out = file;
      const got = await this.#http.ask({
        ...{ url, signal: o.signal, totalMs: FILE_MS, idleMs: IDLE_MS, maxBytes: FILE_BYTES },
        // The digest is of the bytes as they lie there, so they come unpacked by nobody.
        headers: { 'accept-encoding': 'identity' },
        asker: { credentialId: 'packages', runId: o.runId },
        wants: (status) => status === 200,
        into: async (part) => {
          room.left -= part.length;
          if (room.left < 0) throw cannot('these packages are larger than what is fetched at once');
          digest.update(part);
          await out.write(part);
        },
      });
      if (got.status !== 200) throw silent(url, got.status);
    } finally {
      await file?.close();
    }
    if (digest.digest('base64') !== wanted) throw notApproved(p);
  }
}

interface Room {
  left: number;
}

const notApproved = ({ name, version }: ApprovedPackage): XinuError =>
  cannot(`what ${name} ${version} is now is not what the owner approved`, 'conflict');
const silent = (url: URL, status: number): XinuError =>
  new XinuError('tool_failed', `${url.host} answered with ${status}. Nothing was installed`);

/** Lets so many work at a time; the others wait their turn. */
function inTurns(most: number): <T>(work: () => Promise<T>) => Promise<T> {
  let free = most;
  const waiting: (() => void)[] = [];
  return async (work) => {
    if (free > 0) free -= 1;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next === undefined) free += 1;
      else next();
    }
  };
}
