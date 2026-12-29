import { join, normalize } from 'node:path';
import type { Json, JsonObject } from '@xinu/proto';
import { reachable } from '../connections/probe.ts';
import type { Begun } from '../connections/types.ts';
import { admitFolder } from '../desk/work-rows.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import { settingKeysOf } from '../policy/index.ts';
import { itemsInForce } from '../policy/signed-items.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Folders } from '../tools/paths/folders.ts';
import { isIn } from '../tools/paths/guard.ts';
import type { Http } from '../web/http.ts';
import {
  type Place,
  type ReadServer,
  checkPlace,
  definitionDigest,
  isOfAddress,
  readConfig,
  slugOf,
} from './config.ts';
import { type SignInFacts, discover } from './discovery.ts';
import { ADDRESS, listedId } from './descriptors.ts';
import { type Listed, knownOf } from './entry.ts';
import { type PlugInServers, fromPlugIn } from './from-plug-in.ts';
import type { PinnedCopies } from './pinned-copy.ts';
import { connectionReason } from './reach.ts';
import { type Server, type ServerConfig, findServer, keyOf, serverById } from './rows.ts';

const MAX_LABEL = 60;
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** For each store the ids of servers and plug-ins that are being looked at and have no row yet: one list for both. */
const begun = new WeakMap<Store, Set<string>>();

/** The ids of servers: made of what the owner calls each, never the id of something else, and never changed. */
export class ServerIds {
  readonly #store: () => Store;
  readonly #isKept: (id: string) => boolean;

  /** `isKept`: whether files of the other kind lie under this id still, although its row is gone. */
  constructor(store: () => Store, isKept: (id: string) => boolean = () => false) {
    this.#store = store;
    this.#isKept = isKept;
  }
  get #begun(): Set<string> {
    const store = this.#store();
    const there = begun.get(store) ?? new Set<string>();
    begun.set(store, there);
    return there;
  }
  isTaken(r: Reader, id: string): boolean {
    const key = keyOf(id);
    return (
      this.#isKept(id) ||
      findServer(r, id) !== null ||
      settingKeysOf(r, key).length > 0 ||
      settingKeysOf(r, `extension:${id}`).length > 0 ||
      isPlugInId(r, id) ||
      // A bot that was given the one of before would have this one as well.
      itemsInForce(r, 'bot_permission').some(
        (i) =>
          Array.isArray(i.value) &&
          i.value.some((x) => x === key || (typeof x === 'string' && x.startsWith(`${key}:`))),
      )
    );
  }
  isBegun(id: string): boolean {
    return this.#begun.has(id);
  }
  free(...names: string[]): string {
    return this.#store().readTx((r) => this.freeIn(r, ...names));
  }
  /** For whoever makes the row in this very transaction. */
  freeIn(r: Reader, ...names: string[]): string {
    const slug = slugOf(...names);
    for (let n = 1; ; n += 1) {
      const end = n === 1 ? '' : `-${String(n)}`;
      const id = `${slug.slice(0, 64 - end.length).replace(/-+$/, '')}${end}`;
      if (!this.#begun.has(id) && !this.isTaken(r, id)) return id;
    }
  }
  /** Nobody else gets it until the end of this is called. */
  hold(id: string): () => void {
    this.#begun.add(id);
    return () => void this.#begun.delete(id);
  }
}

const isPlugInId = (r: Reader, id: string): boolean =>
  r.prepare('SELECT 1 FROM extensions WHERE id = ?').get([id]) !== undefined;

export interface Beginning {
  store: () => Store;
  ids: ServerIds;
  http: Http;
  copies: PinnedCopies;
  folders: () => Folders;
  changes: () => Pick<PolicyChanges, 'offer' | 'offered'>;
  /** Whether this text looks like a secret, whatever it is called. */
  isSecret: (value: string) => boolean;
  /** Offers the first sheet of a server, in the transaction that makes its row. */
  settle: (t: Tx, s: Server) => void;
  /** The plug-ins that are installed. Null while they are off. */
  plugIns: () => PlugInServers | null;
  /** Whether programs run in the bot's own Mac. */
  isThere: () => boolean;
  /** The address of our own document, when there is one. */
  document: () => string | null;
  /** Puts what stood in the address into the key store, once the row is there. */
  keep: (t: Tx, id: string, values: Record<string, string>) => void;
}

/**
 * What the owner has pasted, as a row that is about to be. A folder is copied and nothing in it runs; of an address only
 * the published metadata is read, without a token. The first sheet is offered together with the row.
 */
export async function begin(
  p: Beginning,
  given: Json,
  q: { space: string; label?: string },
  signal: AbortSignal,
  /** The entry of our own list that the owner chose. `given` is its server then, and nothing that anybody pasted. */
  listed: Listed | null = null,
): Promise<Begun> {
  if (!isObject(given)) throw new XinuError('invalid_argument', 'this is no configuration of a server');
  const isPlugIn = given['plugIn'] !== undefined;
  if (isPlugIn && !p.isThere())
    throw new XinuError('unsupported', "this runs only in the bot's own Mac, which is not there", {
      reason: 'not_supported',
    });
  const its = isPlugIn ? await fromPlugIn(p.plugIns(), given, p) : null;
  const { name, definition, asks, pasted, hasKey } = its ?? pastedIn(p, given, q.space);
  const label = (q.label ?? listed?.entry.name ?? its?.part.server ?? name).slice(0, MAX_LABEL);
  const id = p.ids.free(name, ...(q.label === undefined ? [] : [q.label]));
  const release = p.ids.hold(id);
  const undo = async (): Promise<void> => {
    await p.copies.remove(id, 'server');
    release();
  };
  try {
    let digest = definitionDigest(definition);
    let signIn: SignInFacts | null = null;
    if (definition.kind === 'local') {
      await p.copies.claim(id);
      const from = its?.root ?? pathOf(p.folders(), checkPlace(definition.folder), q.space);
      ({ digest } = await p.copies.copy(from, id, definition));
    } else {
      const parts = { http: p.http, server: id, signal, document: p.document() };
      if (listed !== null) {
        const { issuer } = listed.entry;
        const { registration, issAdvertised } = listed;
        const expected = {
          ...{ kind: listed.signIn, at: definition },
          ...(issuer === undefined ? {} : { issuer }),
          ...(registration === undefined ? {} : { registration }),
          ...(issAdvertised === undefined ? {} : { issAdvertised }),
        };
        signIn = await reachable(expected, parts);
      } else if (!hasKey && asks.every(isOfAddress))
        // One that has a key shows by an answer whether it wants a sign-in as well.
        signIn = await discover(definition, parts);
    }
    const row: ServerConfig = {
      ...{ server: id, definition, digest },
      ...(signIn === null ? {} : { signIn }),
      ...(asks.length === 0 ? {} : { asks }),
      ...(listed === null ? {} : { entry: knownOf(listed) }),
    };
    return {
      service: listed === null ? ADDRESS : listedId(listed.entry.id),
      label,
      config: row as unknown as JsonObject,
      made(t, a) {
        if (isPlugIn) admitFolder(t, 'account');
        // Its own row has the id by now, and nobody else may.
        const all = t
          .prepare(
            "SELECT count(*) AS n FROM accounts WHERE kind = 'mcp' AND json_extract(config, '$.server') = ?",
          )
          .get([id]);
        const s = serverById(t, a.id);
        if (
          Number(all?.['n']) !== 1 ||
          s === null ||
          settingKeysOf(t, keyOf(id)).length > 0 ||
          isPlugInId(t, id)
        )
          throw new XinuError('conflict', 'this name was given away meanwhile. Try again');
        p.settle(t, s);
        if (Object.keys(pasted).length > 0) p.keep(t, a.id, pasted);
        release();
      },
      undo,
    };
  } catch (e) {
    await undo();
    throw connectionReason(e) ?? e;
  }
}
/** One server, out of what the owner has pasted. */
function pastedIn(p: Pick<Beginning, 'folders' | 'isSecret'>, given: JsonObject, space: string): ReadServer {
  const { folder, ...config } = given;
  const place = folder === undefined ? undefined : checkPlace(folder);
  const open = p.folders().list(space);
  const read = readConfig(config, {
    isSecret: p.isSecret,
    isOpen: (value) => value === normalize(value) && open.some((f) => isIn(value, f.path)),
    ...(place === undefined ? {} : { folder: place }),
  });
  const [server] = read;
  if (server === undefined || read.length > 1)
    throw new XinuError('invalid_argument', 'servers are added one at a time', { field: 'definition' });
  return server;
}
/**
 * The same server for somebody else who signed in there. It has an id of its own, so that nothing which the owner signed
 * or allowed for the first counts for it (L28 rule 30), and its tools are read with its own access. Only a server
 * elsewhere has a sign-in, so there are no files to copy.
 */
export function beside(
  p: Pick<Beginning, 'ids' | 'settle'>,
  t: Tx,
  { server, definition, digest, signIn, asks, plain, entry }: Server,
): Pick<Begun, 'config' | 'made'> {
  const row: ServerConfig = {
    ...{ server: p.ids.freeIn(t, server), definition, digest },
    ...(signIn === undefined ? {} : { signIn }),
    ...(asks === undefined ? {} : { asks }),
    ...(plain === undefined ? {} : { plain }),
    ...(entry === undefined ? {} : { entry }),
  };
  return {
    config: row as unknown as JsonObject,
    made(t, a) {
      const s = serverById(t, a.id);
      if (s !== null) p.settle(t, s);
    },
  };
}
/** The real folder behind a place that the owner has opened in this space. */
export function pathOf(folders: Folders, { folderId, relPath }: Place, space: string): string {
  const folder = folders.list(space).find((f) => f.id === folderId);
  if (folder === undefined)
    throw new XinuError('not_found', 'this folder is not open in this space', { field: 'folder' });
  if (
    folder.hostChoice ||
    folders.layers(space).some((l) => l.folder?.hostChoice && l.path.startsWith(folder.path + '/'))
  )
    throw new XinuError('permission_missing', 'Use the file tools for Mac folders.');
  return join(folder.path, relPath);
}
