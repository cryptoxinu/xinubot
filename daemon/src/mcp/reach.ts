import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from '@xinu/proto/signing';
import { ConnectionError } from '../connections/oauth.ts';
import type { Credentials } from '../connections/types.ts';
import { XinuError } from '../errors.ts';
import type { Folders } from '../tools/paths/folders.ts';
import { isIn } from '../tools/paths/guard.ts';
import type { Http } from '../web/http.ts';
import { wholeAddress } from './address.ts';
import { McpClient, type Met, NotSent } from './client.ts';
import type { LocalServer, Place, RemoteServer } from './config.ts';
import type { LocalServers, LocalSpec } from './local.ts';
import { OwnKey } from './own-key.ts';
import type { PinnedCopies } from './pinned-copy.ts';
import { Challenge, Forgotten, RemoteLine } from './remote.ts';
import { type Server, hasWorked } from './rows.ts';

export interface ReachParts {
  http: Http;
  locals: LocalServers;
  copies: PinnedCopies;
  folders: () => Folders;
  /** The data folder, which no server sees. */
  data: string;
  /** The server says that its tools are not what they were. */
  onChanged: (server: string) => void;
  /** The files of its copy are not those that were signed. */
  onSpoiled: (s: Server) => void;
}
export interface Use {
  signal: AbortSignal;
  runId?: string;
  /** The key is being tried, and is not in force yet. */
  isTried?: boolean;
}

/** The way to one server, whether it runs here or elsewhere, with its own secrets and nobody else's. */
export class Reach {
  readonly #p: ReachParts;
  /** What the servers over HTTP have said of themselves, so that a call needs one request. */
  readonly #met = new Map<string, { key: string; met: Met; session: string | null }>();

  constructor(p: ReachParts) {
    this.#p = p;
  }

  /** `isNew`: nothing was known of the server before, so its tools have to be looked at first. */
  async use<T>(
    s: Server,
    c: Credentials,
    o: Use,
    fn: (client: McpClient, isNew: boolean) => Promise<T>,
  ): Promise<T> {
    const { definition: d } = s;
    if (d.kind === 'local')
      return this.#p.locals.use(s.server, () => this.#spec(s, d, c, o.runId), o.signal, fn, {
        ...{ binding: s.account.binding, isTried: o.isTried === true },
        key: () => sha256Hex(JSON.stringify([s.digest, secretsOf(d, c)])),
      });
    try {
      return await this.#over(s, d, c, o, fn);
    } catch (e) {
      // Whoever asks for something that must not be done twice lets no such error through.
      if (!(e instanceof Forgotten)) throw e;
      this.forget(s.server);
      return this.#over(s, d, c, o, fn);
    }
  }
  /** What a server gets of the owner, for whoever reads something that it says. */
  keyOf({ asks = [] }: Pick<Server, 'asks'>, c: Pick<Credentials, 'entry'>): OwnKey {
    return new OwnKey(Object.fromEntries(asks.map((name) => [name, c.entry(name) ?? ''])));
  }
  forget(server: string): void {
    this.#met.delete(server);
  }

  async #over<T>(
    s: Server,
    definition: RemoteServer,
    c: Credentials,
    o: Use,
    fn: (client: McpClient, isNew: boolean) => Promise<T>,
  ): Promise<T> {
    const key = `${s.digest} ${s.account.binding}`;
    // Access that is tried beside one that works may be that of somebody else: neither goes on where the other was.
    const isBeside = o.isTried === true && hasWorked(s);
    const known = isBeside ? undefined : this.#met.get(s.server);
    const before = known?.key === key ? known : undefined;
    const line = new RemoteLine({
      ...{ http: this.#p.http, server: s.server, definition, secrets: headersOf(definition, c) },
      address: addressOf(definition, c),
      key: this.keyOf(s, c),
      token: s.signIn === undefined ? null : () => c.token(),
      ...(o.runId === undefined ? {} : { runId: o.runId }),
      ...(before === undefined ? {} : { session: before.session }),
    });
    line.onNotice = (method) => {
      if (method === 'notifications/tools/list_changed') this.#p.onChanged(s.server);
    };
    const client = new McpClient(line, before?.met);
    await client.connect({ signal: o.signal, timeoutMs: definition.startupTimeoutSec * 1000 });
    const { met } = client;
    if (met !== null && !isBeside) this.#met.set(s.server, { key, met, session: line.session });
    return fn(client, before === undefined);
  }

  /** Read anew for each start, so that a folder or a file that has changed since counts as it is now. */
  async #spec(s: Server, definition: LocalServer, c: Credentials, runId?: string): Promise<LocalSpec> {
    const { copies, folders, data } = this.#p;
    if (!(await copies.check(s.server, s.digest, definition))) {
      this.#p.onSpoiled(s);
      throw new NotSent('policy_blocked', 'the files of this server are not those that were signed', {
        reason: 'files_changed',
      });
    }
    const [open, layers] = [folders().list(s.space), folders().layers(s.space)];
    const at = ({ folderId, relPath }: Place, access: 'read' | 'write'): string => {
      const folder = open.find((f) => f.id === folderId && (access === 'read' || f.access === 'write'));
      const path = folder === undefined ? null : realPath(join(folder.path, relPath));
      // The innermost folder that holds the path decides, as it does for the file tools.
      const inner = layers.findLast((l) => isIn(path ?? '', l.path))?.folder ?? null;
      const isShut = inner === null || (access === 'write' && inner.access !== 'write');
      if (folder === undefined || path === null || !isIn(path, folder.path) || isShut)
        throw new NotSent('not_found', 'a folder that this server needs is not open to it');
      return path;
    };
    const idsOf = (places: readonly Place[]): string[] => [...new Set(places.map((p) => p.folderId))];
    const its = idsOf([...definition.readPaths, ...definition.writePaths]);
    const writeRoots = definition.writePaths.map((p) => at(p, 'write'));
    return {
      ...{ copy: copies.pathOf(s.server, s.digest), space: s.space, account: s.id, definition },
      ...(runId === undefined ? {} : { runId }),
      hold: () => folders().hold(s.space, its, idsOf(definition.writePaths)),
      secrets: secretsOf(definition, c),
      readRoots: definition.readPaths.map((p) => at(p, 'read')),
      writeRoots,
      // It gets the paths that were signed for it and no other folder, however many are open to the bots. One for
      // reading only stays that where it lies in one that the server may write.
      owner: {
        layers: layers.filter(
          (l) =>
            l.folder === null ||
            (l.folder.access === 'read' && writeRoots.some((root) => isIn(l.path, root))),
        ),
        data,
      },
    };
  }
}

const realPath = (path: string): string | null => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};
function entry(c: Credentials, name: string): string {
  const value = c.entry(name);
  if (value === undefined || value === '') throw new ConnectionError('key_missing');
  return value;
}
const secretsOf = (d: LocalServer, c: Credentials): Record<string, string> =>
  Object.fromEntries(d.envSecretKeys.map((name) => [name, entry(c, `env.${name}`)]));
function headersOf(d: RemoteServer, c: Credentials): Record<string, string> {
  return Object.fromEntries(
    d.headerSecretKeys.map((name) => {
      const value = entry(c, `headers.${name}`);
      if (!/^[\t\x20-\x7e]+$/.test(value)) throw new ConnectionError('key_rejected');
      // Whoever pastes a key pastes the key, and not the word that stands before it.
      const isBare = name.toLowerCase() === 'authorization' && !value.includes(' ');
      return [name, isBare ? `Bearer ${value}` : value];
    }),
  );
}

function addressOf(d: RemoteServer, c: Credentials): string {
  const address = wholeAddress(d, (name) => entry(c, `url.${name}`));
  if (address === null) throw new ConnectionError('key_rejected');
  return address;
}

/** What went wrong at a server, in the words of Connections. Null: that says nothing of the connection. */
export function connectionReason(e: unknown): ConnectionError | null {
  if (e instanceof ConnectionError) return e;
  if (e instanceof Challenge) return new ConnectionError(e.reason);
  if (!(e instanceof XinuError)) return null;
  const reason = e.details?.['reason'];
  if (reason === 'issuer_changed' || reason === 'not_supported') return new ConnectionError(reason);
  if (reason === 'busy' || e.details?.['status'] === 403) return new ConnectionError('turned_away');
  if (reason === 'server_unreachable' || e.code === 'timeout')
    return new ConnectionError('server_unreachable');
  return e.code === 'unsupported' ? new ConnectionError('not_supported') : null;
}
