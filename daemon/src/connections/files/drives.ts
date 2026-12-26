import { randomUUID } from 'node:crypto';
import { closeSync, createReadStream, openSync, readdirSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { Labels } from '@xinu/proto';
import type { FileRecord, Workspace } from '../../engine/workspace.ts';
import { XinuError, diskError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { BlobStore } from '../../store/blobs.ts';
import type { Store } from '../../store/index.ts';
import type { Http } from '../../web/http.ts';
import { reasonOf } from '../oauth.ts';
import { sourceRef } from '../registry.ts';
import { findRow, rootOf, stateOf } from '../rows.ts';
import type { Connections } from '../service.ts';
import type { Account, ConnectionDescriptor, ConnectionReason, Credentials } from '../types.ts';
import { PDF, isOnlyThere, isPrinted } from './google.ts';
import { Line, Met } from './line.ts';
import {
  type CloudAccount,
  type CloudFile,
  type CloudFiles,
  type CloudQuery,
  type Drive,
  type WhoCanOpen,
  asked,
  isFileId,
  stateIn,
} from './types.ts';

/** The largest file that is taken, whatever is asked for (rule 55). */
export const MOST_BYTES = 50 * 1024 * 1024;
/** The beginning of the names of our files in the quarantine. */
const OURS = 'cloud-';

export interface DrivesParts {
  clock: Clock;
  store: () => Store;
  http: Http;
  connections: () => Pick<Connections, 'use' | 'turn' | 'quiet' | 'reportFailure' | 'noteSync'>;
  workspace: () => Pick<Workspace, 'place' | 'labelsOf'>;
  blobs: () => Pick<BlobStore, 'put'>;
  quarantine: string;
}

interface Brought {
  /** The name in the quarantine, and the whole path of it. */
  quarantine: string;
  path: string;
  file: CloudFile;
  labels: Labels;
  maxBytes: number;
}
const ONLY_THERE = 'this exists at the service only, and is no file to download';
/** What a service says of a file is a text from outside. */
const typeOf = (said: string): string =>
  /^[a-z]+\/[a-z0-9.+-]{1,100}$/.test(said) ? said : 'application/octet-stream';

const tooLarge = (maxBytes: number): XinuError =>
  new XinuError('unsupported', 'this file is larger than what is downloaded', { maxBytes });

/** Every account with files, whichever service has them. It reads, and it asks only when somebody asks it. */
export class Drives implements CloudFiles {
  readonly #p: DrivesParts;
  readonly #drives: readonly Drive[];
  /** The accounts whose last request failed. Only these are looked at when nobody asks for a file. */
  readonly #failed = new Set<string>();
  /** The beginning of the names that this process gives. */
  readonly #mine = `${OURS}${randomUUID().slice(0, 8)}-`;

  constructor(p: DrivesParts, drives: readonly Drive[]) {
    [this.#p, this.#drives] = [p, drives];
  }

  /** What a kill in the middle of a download has left goes. What is under way now stays. */
  sweep(): void {
    for (const name of readdirSync(this.#p.quarantine))
      if (name.startsWith(OURS) && !name.startsWith(this.#mine))
        rmSync(join(this.#p.quarantine, name), { force: true });
  }

  async search(
    a: CloudAccount,
    q: CloudQuery,
    limit: number,
    signal?: AbortSignal,
  ): Promise<{ hits: CloudFile[]; truncated: boolean }> {
    const wanted = asked(q, limit);
    return this.#work(a, { signal }, (drive, line) => drive.search(line, wanted));
  }

  meta(a: CloudAccount, fileId: string, signal?: AbortSignal): Promise<CloudFile> {
    return this.#work(a, { fileId, signal }, (drive, line) => drive.meta(line, fileId));
  }

  access(a: CloudAccount, fileId: string, signal?: AbortSignal): Promise<WhoCanOpen> {
    return this.#work(a, { fileId, signal }, async (drive, line) => {
      try {
        return await drive.access(line, fileId);
      } catch (e) {
        // A no to this one question. That the service did not answer at all, or not to us, is said as it is.
        if (e instanceof XinuError && (e.code === 'not_found' || e.code === 'tool_failed') && !line.isOver)
          return 'unknown';
        throw e;
      }
    });
  }

  download(
    a: CloudAccount,
    fileId: string,
    o: { runId: string; maxBytes: number; signal?: AbortSignal },
  ): Promise<FileRecord> {
    const { runId } = o;
    return this.#bring(a, fileId, o, async ({ quarantine, file, labels }) => {
      const relPath = await this.#p.workspace().place(runId, { quarantine, labels }, file.name);
      return this.#p.workspace().labelsOf(runId, relPath);
    });
  }

  keep(
    a: CloudAccount,
    fileId: string,
    o: { maxBytes: number; signal?: AbortSignal },
  ): Promise<{ blob: string; name: string; labels: Labels }> {
    return this.#bring(a, fileId, { ...o, mayPrint: true }, async ({ path, file, labels, maxBytes }) => {
      const mediaType = isOnlyThere(file) ? PDF : typeOf(file.mediaType);
      const about = { mediaType, origin: 'untrusted', labels, maxBytes } as const;
      const { sha256: blob } = await this.#p.blobs().put(createReadStream(path), about);
      return { blob, name: isOnlyThere(file) ? `${file.name}.pdf` : file.name, labels };
    });
  }

  /** The bytes of one version, in the quarantine for as long as `keep` works. */
  #bring<T>(
    a: CloudAccount,
    fileId: string,
    o: { runId?: string; maxBytes: number; signal?: AbortSignal; mayPrint?: true },
    keep: (one: Brought) => Promise<T>,
  ): Promise<T> {
    const { signal, runId } = o;
    const maxBytes = Math.min(o.maxBytes, MOST_BYTES);
    const by = { fileId, signal, ...(runId === undefined ? {} : { runId }) };
    return this.#work(a, by, async (drive, line) => {
      const before = await drive.meta(line, fileId);
      const isPrint = o.mayPrint === true && isPrinted(before);
      if (isOnlyThere(before) && !isPrint) throw new XinuError('unsupported', ONLY_THERE);
      if (before.size > maxBytes) throw tooLarge(maxBytes);
      const quarantine = this.#mine + randomUUID();
      const path = join(this.#p.quarantine, quarantine);
      try {
        await this.#take(path, (into) => {
          const taking = { maxBytes, into };
          return isPrint && drive.asPdf !== undefined
            ? drive.asPdf(line, fileId, taking)
            : drive.bytes(line, fileId, taking);
        });
        // Somebody may have written to it while it was read: then the bytes are of neither version.
        if (stateIn(await drive.meta(line, fileId)) !== stateIn(before))
          throw new XinuError('conflict', 'the file was changed while it was read; nothing of it was kept');
        line.goOn();
        const labels = {
          ...{ spaces: [a.space], private: true, untrusted: true },
          privateSources: [sourceRef(a.id, fileId)],
        };
        return await keep({ quarantine, path, file: before, labels, maxBytes });
      } finally {
        rmSync(path, { force: true });
      }
    });
  }

  async #take(path: string, fn: (into: (part: Buffer) => void) => Promise<void>): Promise<void> {
    const fd = openSync(path, 'wx', 0o600);
    try {
      await fn((part) => {
        try {
          for (let at = 0; at < part.length;) at += writeSync(fd, part, at);
        } catch (e) {
          throw diskError(e);
        }
      });
    } finally {
      closeSync(fd);
    }
  }

  /** All that is done for an account by its id: it ends with a pause, and what the service says of it is passed on. */
  async #work<T>(
    a: CloudAccount,
    o: { fileId?: string; runId?: string; signal?: AbortSignal | undefined },
    fn: (drive: Drive, line: Line) => Promise<T>,
  ): Promise<T> {
    if (o.fileId !== undefined && !isFileId(o.fileId))
      throw new XinuError('invalid_argument', 'this is no id of a file', { field: 'fileId' });
    const row = this.#p.store().readTx((r) => {
      const found = findRow(r, a.id);
      return found === null ? null : { service: stateOf(found).service, root: rootOf(r, found) };
    });
    const drive = this.#drives.find((d) => d.id === row?.service);
    if (row === null || drive === undefined)
      throw new XinuError('not_found', 'there is no such account with files');
    const connections = this.#p.connections();
    try {
      const done = await connections.use(
        a.id,
        a.space,
        (c, s) => fn(drive, this.#line(drive, a.id, c, s, o.runId)),
        o.signal,
        row.root.binding,
      );
      this.#failed.delete(a.id);
      connections.noteSync(a.id);
      return done;
    } catch (e) {
      if (!(e instanceof Met)) throw e;
      this.#failed.add(a.id);
      connections.reportFailure(a.id, ofThisPart(e.reason), undefined, stateOf(row.root).inForce);
      if (e.reason !== 'expired') throw e;
      const details = { accountId: row.root.id, reason: e.reason };
      throw new XinuError('needs_sign_in', 'the service does not take the sign-in of this account', details);
    }
  }

  #line(drive: Drive, id: string, credentials: Credentials, signal: AbortSignal, runId?: string): Line {
    const { http, clock, connections } = this.#p;
    return new Line({
      ...{ http, clock, credentials, signal, meaning: (body) => drive.meaning(body) },
      asker: { credentialId: `files:${id}`, ...(runId === undefined ? {} : { runId }) },
      turn: () => connections().turn(id, signal),
      quiet: (ms) => connections().quiet(id, ms),
    });
  }

  /** The part "Files" of the suite of this service. */
  descriptor(drive: Drive): ConnectionDescriptor {
    const lineOf = (a: Account, c: Credentials): Line =>
      this.#line(drive, a.id, c, c.signal ?? new AbortController().signal);
    return {
      ...{ id: drive.id, name: 'Files', suite: drive.suite, group: 'files', accountKind: 'files' },
      ...{ route: 'built_in', signIn: 'oauth', redirect: 'loopback' },
      can: { reads: [drive.reads], asks: [] },
      oauth: () => ({ scopes: [drive.scope] }),
      // It never writes, so nobody can have allowed it to.
      granted: (_a, _c, scopes, use) =>
        Promise.resolve(
          scopes === null ? 'unknown' : use === 'read' && has(scopes, drive.scope) ? 'yes' : 'no',
        ),
      async proof(a, c) {
        const { email, preferred_username: name } = c.claims() ?? {};
        const account = [email, name, stateOf(a).shown].find((x) => typeof x === 'string') ?? '';
        const newest = await drive.newest(lineOf(a, c));
        return { account: String(account), item: newest ?? 'No files yet' };
      },
      health: (a, c) => this.#health(drive, a, c, () => lineOf(a, c)),
    };
  }

  /** The renewal of the sign-in shows that it goes on, so the service is asked for files only after it has said no. */
  async #health(
    drive: Drive,
    a: Account,
    c: Credentials,
    line: () => Line,
  ): Promise<ConnectionReason | null> {
    const isWell = a.state === 'ok' && stateOf(a).reason === undefined && !this.#failed.has(a.id);
    try {
      if (isWell) await c.token();
      else await drive.newest(line());
      this.#failed.delete(a.id);
      return null;
    } catch (e) {
      const reason = reasonOf(e);
      if (reason === null) throw e;
      return ofThisPart(reason);
    }
  }
}

/** Microsoft may write the name of its service in front, and either may change the case. */
const has = (scopes: readonly string[], wanted: string): boolean =>
  scopes.some((s) => s.toLowerCase().replace('https://graph.microsoft.com/', '') === wanted.toLowerCase());

/**
 * That Drive is not switched on, or that this account has no place for files, stops this part alone: the mail of the same
 * suite goes on. The sign-in to which "Allow more" leads then says what is missing.
 */
const ofThisPart = (reason: ConnectionReason): ConnectionReason =>
  reason === 'setup_incomplete' || reason === 'not_supported' ? 'more_access_needed' : reason;
