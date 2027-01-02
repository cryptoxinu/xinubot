import { AsyncLocalStorage } from 'node:async_hooks';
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
import { changeRow, findRow, rootOf, stateOf } from '../rows.ts';
import type { Connections } from '../service.ts';
import type { Account, ConnectionDescriptor, ConnectionReason, Credentials, Use } from '../types.ts';
import { isInExcel } from './excel.ts';
import { PDF, isOnlyThere, isPrinted } from './google.ts';
import { Line, Met, noSuchFile } from './line.ts';
import { pickedDrive, pickedOnly } from './picked.ts';
import {
  type CloudAccount,
  type CloudFile,
  type CloudFiles,
  type CloudQuery,
  type Content,
  type Drive,
  type NewFile,
  type Proof,
  type Taking,
  type Waits,
  type NamedReaders,
  type WhoCanOpen,
  asked,
  isFileId,
  objectOf,
  stateIn,
} from './types.ts';
import type { InBook, Step } from './steps.ts';
import { type FilesAccount, type NamedFile, filesAccounts, meant, namedIn, several } from './which.ts';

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
/** What a service says of a file is a text from outside. */
const typeOf = (said: string): string =>
  /^[a-z]+\/[a-z0-9.+-]{1,100}$/.test(said) ? said : 'application/octet-stream';

const tooLarge = (maxBytes: number): XinuError =>
  new XinuError('unsupported', 'this file is larger than what is downloaded', { maxBytes });

export const notSwitched = (): XinuError =>
  new XinuError(
    'policy_blocked',
    'the owner lets bots read the files of this account and not change them. They can allow it under Connections, in the menu beside “Files”: “Let bots edit”',
  );
/** A number for the way in which workbooks are changed. A new one asks for a new proof. */
const WAY = 1;
const forRun = (o: { runId?: string; signal?: AbortSignal }): { runId?: string; signal?: AbortSignal } => ({
  ...(o.runId === undefined ? {} : { runId: o.runId }),
  ...(o.signal === undefined ? {} : { signal: o.signal }),
});
const onlyThere = (): XinuError =>
  new XinuError('unsupported', 'this exists at the service only, and is no file to download', {
    notYet: 'kind',
  });

/** The bytes of one version of a file, or of the PDF that its service makes of it. */
async function wholeOf(
  drive: Drive,
  line: Line,
  file: CloudFile,
  taking: Taking,
  isPrint = false,
): Promise<void> {
  if (file.size > taking.maxBytes) throw tooLarge(taking.maxBytes);
  await (isPrint && drive.asPdf !== undefined
    ? drive.asPdf(line, file.fileId, taking)
    : drive.bytes(line, file.fileId, taking));
  // Somebody may have written to it while it was read: then the bytes are of neither version.
  if (stateIn(await drive.meta(line, file.fileId)) !== stateIn(file))
    throw new XinuError('conflict', 'the file was changed while it was read; nothing of it was kept');
}

/** Every account with files, whichever service has them. It reads, and it asks only when somebody asks it. */
export class Drives implements CloudFiles {
  readonly #p: DrivesParts;
  readonly #drives: readonly Drive[];
  /** The accounts whose last request failed. Only these are looked at when nobody asks for a file. */
  readonly #failed = new Set<string>();
  /** The beginning of the names that this process gives. */
  readonly #mine = `${OURS}${randomUUID().slice(0, 8)}-`;

  /** Who hears of the waits in the work that is under way. One edit asks in twenty places, so none of them hands it on. */
  readonly #tells = new AsyncLocalStorage<(w: Waits | null) => void>();

  constructor(p: DrivesParts, drives: readonly Drive[]) {
    [this.#p, this.#drives] = [p, drives];
  }

  telling<T>(tells: (w: Waits | null) => void, work: () => Promise<T>): Promise<T> {
    return this.#tells.run(tells, work);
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
    return this.#asks(a, { fileId, signal }, (drive, line) => drive.access(line, fileId));
  }
  people(a: CloudAccount, fileId: string, signal?: AbortSignal): Promise<NamedReaders> {
    return this.#asks(a, { fileId, signal }, (drive, line) => drive.people(line, fileId));
  }
  writers(a: CloudAccount, fileId: string, since: string, signal?: AbortSignal): Promise<NamedReaders> {
    return this.#asks(
      a,
      { fileId, signal },
      async (drive, line) => (await drive.writers?.(line, fileId, since)) ?? 'unknown',
    );
  }
  #asks<T>(
    a: CloudAccount,
    o: { fileId: string; signal: AbortSignal | undefined },
    ask: (drive: Drive, line: Line) => Promise<T>,
  ): Promise<T | 'unknown'> {
    return this.#work(a, o, async (drive, line) => {
      try {
        return await ask(drive, line);
      } catch (e) {
        // A no to this one question. That the service did not answer at all, or not to us, is said as it is.
        if (e instanceof XinuError && (e.code === 'not_found' || e.code === 'tool_failed') && !line.isOver)
          return 'unknown';
        throw e;
      }
    });
  }

  /** Without a folder that this account may know, the new file lies at the top of its own drive, where nobody else is. */
  async accessBeside(a: CloudAccount, { folder }: CloudFile, signal?: AbortSignal): Promise<WhoCanOpen> {
    return folder === undefined ? 'only_owner' : this.access(a, folder, signal);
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
    o: { maxBytes: number; signal?: AbortSignal; expected?: string },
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
    o: { runId?: string; maxBytes: number; signal?: AbortSignal; mayPrint?: true; expected?: string },
    keep: (one: Brought) => Promise<T>,
  ): Promise<T> {
    const { signal, runId } = o;
    const maxBytes = Math.min(o.maxBytes, MOST_BYTES);
    const by = { fileId, signal, ...(runId === undefined ? {} : { runId }) };
    return this.#work(a, by, async (drive, line) => {
      const before = await drive.meta(line, fileId);
      if (o.expected !== undefined && stateIn(before) !== o.expected)
        throw new XinuError('conflict', 'the file has changed since it was chosen');
      const isPrint = o.mayPrint === true && isPrinted(before);
      if (isOnlyThere(before) && !isPrint) throw onlyThere();
      const quarantine = this.#mine + randomUUID();
      const path = join(this.#p.quarantine, quarantine);
      try {
        await this.#take(path, (into) => wholeOf(drive, line, before, { maxBytes, into }, isPrint));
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

  async locate(
    space: string,
    { account, fileId }: NamedFile,
    signal?: AbortSignal,
  ): Promise<{ account: FilesAccount; file: CloudFile }> {
    const named = namedIn(fileId);
    const all = this.#accountsIn(space);
    const look = (a: CloudAccount): Promise<CloudFile> =>
      this.#work(a, { signal }, async (drive, line) => {
        if ('id' in named) return drive.meta(line, named.id);
        if (drive.linked === undefined) throw noSuchFile();
        return drive.meta(line, await drive.linked(line, named.link));
      });
    const can = meant(all, account, named.suite);
    const [only] = can;
    if (only !== undefined && can.length === 1) return { account: only, file: await look(only) };
    // Each is asked, as nobody can see at an id whose it is.
    const found: { account: FilesAccount; file: CloudFile }[] = [];
    let missed: unknown = noSuchFile();
    for (const a of can)
      try {
        found.push({ account: a, file: await look(a) });
      } catch (e) {
        if (signal?.aborted === true || !(e instanceof XinuError)) throw e;
        if (e.code !== 'not_found') missed = e;
      }
    const [first] = found;
    if (first === undefined) throw missed;
    if (found.length > 1) throw several(found.map((f) => f.account));
    return first;
  }

  #accountsIn(space: string): FilesAccount[] {
    const services = new Map(this.#drives.map((d) => [d.id, d.suite]));
    return this.#p.store().readTx((r) => filesAccounts(r, space, services));
  }
  suiteOf(accountId: string): string | null {
    const row = this.#p.store().readTx((r) => findRow(r, accountId));
    if (row === null || row.connection === null) return null;
    const { service } = stateOf(row);
    return this.#drives.find((d) => d.id === service)?.suite ?? null;
  }
  others(a: CloudAccount, suite: string | null): CloudAccount[] {
    return this.#accountsIn(a.space).filter((x) => x.id !== a.id && (suite === null || x.suite === suite));
  }

  read(
    a: CloudAccount,
    file: CloudFile,
    { runId, signal }: { runId?: string; signal?: AbortSignal },
  ): Promise<Content> {
    const { fileId } = file;
    return this.#work(
      a,
      { fileId, signal, ...(runId === undefined ? {} : { runId }) },
      async (drive, line) => {
        const parts: Buffer[] = [];
        const taking = { maxBytes: MOST_BYTES, into: (part: Buffer): void => void parts.push(part) };
        const own = isOnlyThere(file) ? await drive.own?.(line, file, taking) : undefined;
        if (own === null) throw onlyThere();
        if (own === undefined) await wholeOf(drive, line, file, taking);
        line.goOn();
        return { bytes: Buffer.concat(parts), ...own };
      },
    );
  }

  mayWrite(a: CloudAccount): boolean {
    return this.#p.store().readTx((r) => {
      const row = findRow(r, a.id);
      return row !== null && row.space === a.space && stateOf(row).use === 'read_write';
    });
  }

  change(
    a: CloudAccount,
    file: CloudFile,
    o: { steps: readonly Step[]; book: InBook; mayGo: () => void; runId?: string; signal?: AbortSignal },
  ): Promise<void> {
    const { steps, book } = o;
    return this.#work(a, { ...forRun(o), fileId: file.fileId }, (drive, line) =>
      drive.change(line, file, { steps, book, mayGo: this.#may(a, line, o.mayGo) }),
    );
  }

  isInPlace(a: CloudAccount, file: CloudFile): boolean {
    return file.nativeSheet || (isInExcel(file) && this.proofOf(a) === 'holds');
  }
  proofOf(a: CloudAccount): Proof {
    return this.#p.store().readTx((r) => {
      const row = findRow(r, a.id);
      const known = objectOf(row?.config['workbooks']);
      // Another sign-in may be one at another service, a new program may ask in a new way, and a second account begins with
      // what the first one knew.
      const isOfNow =
        row !== null &&
        known['account'] === a.id &&
        known['binding'] === rootOf(r, row).binding &&
        known['way'] === WAY;
      const { proof } = known;
      return isOfNow && (proof === 'holds' || proof === 'fails') ? proof : 'none';
    });
  }
  noteProof(a: CloudAccount, proof: Proof): void {
    const { store, clock } = this.#p;
    store().tx((t) => {
      const row = findRow(t, a.id);
      if (row === null) return;
      const { binding } = rootOf(t, row);
      changeRow(t, clock, a.id, { config: { workbooks: { proof, account: a.id, binding, way: WAY } } });
    });
  }

  beside(a: CloudAccount, file: CloudFile, name: string, signal?: AbortSignal): Promise<CloudFile | null> {
    return this.#work(a, { fileId: file.fileId, signal }, (drive, line) => drive.beside(line, file, name));
  }
  upload(
    a: CloudAccount,
    file: CloudFile,
    o: NewFile & { mayGo: (id: string | null) => void; runId?: string; signal?: AbortSignal },
  ): Promise<{ file: CloudFile; isBeside: boolean }> {
    if (o.bytes.length > MOST_BYTES) throw tooLarge(MOST_BYTES);
    return this.#work(a, { ...forRun(o), fileId: file.fileId }, (drive, line) => {
      let id: string | null = null;
      const mayGo = this.#may(a, line, () => o.mayGo(id));
      return drive.upload(line, file, {
        ...o,
        mayGo: (given) => {
          id = given;
          mayGo();
        },
      });
    });
  }
  async makeOwn(a: CloudAccount, o: NewFile & { signal?: AbortSignal }): Promise<CloudFile> {
    const made = await this.#work(a, { signal: o.signal }, (drive, line) => {
      const mayGo = this.#may(a, line, () => undefined);
      return drive.upload(line, 'own', { ...o, mayGo });
    });
    return made.file;
  }
  removeOwn(a: CloudAccount, name: string, signal?: AbortSignal): Promise<void> {
    return this.#work(a, { signal }, async (drive, line) => drive.removeOwn?.(line, name));
  }

  /** Asked right before something goes out: the owner may have switched it off while somebody waited. */
  #may(a: CloudAccount, line: Line, own: () => void): () => void {
    return () => {
      line.goOn();
      if (!this.mayWrite(a)) throw notSwitched();
      own();
    };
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
    const tells = this.#tells.getStore();
    const hears = (until: number | null): void =>
      tells?.(until === null ? null : { service: drive.by, until });
    return new Line({
      ...{ http, clock, credentials, signal, meaning: (body) => drive.meaning(body) },
      asker: { credentialId: `files:${id}`, ...(runId === undefined ? {} : { runId }) },
      turn: () => connections().turn(id, signal, tells === undefined ? undefined : hears),
      quiet: (ms) => connections().quiet(id, ms),
    });
  }

  /** The part "Files" of the suite of this service. */
  descriptor(drive: Drive): ConnectionDescriptor {
    return {
      ...{ ...this.#base(drive), name: 'Files', suite: drive.suite },
      ...{ isWrittenOnlyIfAllowed: true, can: { reads: [drive.reads], asks: [drive.writes.asks] } },
      oauth: (_a, use) => ({ scopes: scopesFor(drive, use) }),
      granted: (_a, _c, scopes, use) =>
        Promise.resolve(
          scopes === null
            ? 'unknown'
            : scopesFor(drive, use).every((s) => has(scopes, s) || isWithin(drive, s, scopes))
              ? 'yes'
              : 'no',
        ),
    };
  }
  /** The files that the owner picks one by one, as a service of its own. */
  picked(): ConnectionDescriptor {
    return { ...this.#base(pickedDrive), ...pickedOnly(this.#lineOf(pickedDrive)) };
  }
  #lineOf(drive: Drive): (a: Account, c: Credentials) => Line {
    return (a, c) => this.#line(drive, a.id, c, c.signal ?? new AbortController().signal);
  }
  /** What every account with files has in common. */
  #base(
    drive: Drive,
  ): Pick<
    ConnectionDescriptor,
    'id' | 'group' | 'accountKind' | 'route' | 'signIn' | 'redirect' | 'proof' | 'health'
  > {
    const lineOf = this.#lineOf(drive);
    return {
      ...{ id: drive.id, group: 'files', accountKind: 'files' },
      ...{ route: 'built_in', signIn: 'oauth', redirect: 'loopback' },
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

const scopesFor = ({ scope, writes }: Drive, use: Use): string[] =>
  use === 'read' ? [scope] : [scope, ...writes.scopes];
/** Microsoft leaves out the right to read where that to write holds it. */
const isWithin = ({ id, scope, writes }: Drive, wanted: string, scopes: readonly string[]): boolean =>
  id === 'microsoft_files' && wanted === scope && writes.scopes.some((s) => has(scopes, s));
/** Microsoft may write the name of its service in front, and either may change the case. */
const has = (scopes: readonly string[], wanted: string): boolean =>
  scopes.some((s) => s.toLowerCase().replace('https://graph.microsoft.com/', '') === wanted.toLowerCase());

/**
 * That Drive is not switched on, or that this account has no place for files, stops this part alone: the mail of the same
 * suite goes on. The sign-in to which "Allow more" leads then says what is missing.
 */
const ofThisPart = (reason: ConnectionReason): ConnectionReason =>
  reason === 'setup_incomplete' || reason === 'not_supported' ? 'more_access_needed' : reason;
