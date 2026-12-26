import { once } from 'node:events';
import { type Stats, lstatSync } from 'node:fs';
import { type IncomingMessage, request } from 'node:http';
import { type Socket, connect } from 'node:net';
import { dirname, isAbsolute, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { XinuError } from '../errors.ts';
import { extraEntriesOf, withExtraEntries } from '../store/datadir.ts';

/** What stands for the address of a model on a socket. No name server has it, so a request that missed the socket goes nowhere. */
export const ON_A_SOCKET = 'http://model.invalid/v1';
/** The longest path that a socket can have on a Mac, in bytes. */
const LONGEST = 103;
const OWN = process.getuid?.() ?? -1;
const [OTHERS_WRITE, OTHERS, STICKY] = [0o022, 0o077, 0o1000];

const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', `the socket of a model ${why}`);
};

/** The path of a socket as an entry names it: whole, plain and short enough. */
export function socketPath(v: unknown): string {
  if (typeof v !== 'string' || !isAbsolute(v) || normalize(v) !== v || v.endsWith('/') || /\p{C}/u.test(v))
    return wrong('is named by its whole path, without a link or a detour');
  if (Buffer.byteLength(v) > LONGEST) return wrong(`has a path of at most ${LONGEST} bytes`);
  return v;
}

const refuse = (path: string, why: string): never => {
  throw new XinuError('provider_not_allowed', `${path} ${why}, so nothing is sent to the model behind it`);
};

interface Place {
  folder: Stats;
  /** Null while no model runs. */
  socket: Stats | null;
}
function placed(path: string, me: number): Place {
  const folderPath = dirname(path);
  for (let at = dirname(folderPath); ; at = dirname(at)) {
    const s = lstatSync(at);
    if (s.isSymbolicLink()) refuse(at, 'is a link');
    if (s.uid !== 0 && s.uid !== me) refuse(at, 'belongs to another account');
    // In a folder such as /private/tmp nobody can move what is another's.
    if ((s.mode & OTHERS_WRITE) !== 0 && (s.mode & STICKY) === 0)
      refuse(at, 'can be changed by other accounts');
    if (at === dirname(at)) break;
  }
  const folder = lstatSync(folderPath);
  if (!folder.isDirectory()) refuse(folderPath, folder.isSymbolicLink() ? 'is a link' : 'is no folder');
  if (folder.uid !== me) refuse(folderPath, 'belongs to another account');
  if ((folder.mode & OTHERS) !== 0) refuse(folderPath, 'is open to other accounts');
  const socket = lstatSync(path, { throwIfNoEntry: false }) ?? null;
  if (socket !== null) {
    if (!socket.isSocket()) refuse(path, socket.isSymbolicLink() ? 'is a link' : 'is no socket');
    if (socket.uid !== me) refuse(path, 'belongs to another account');
    if ((socket.mode & OTHERS_WRITE) !== 0) refuse(path, 'is open to other accounts');
  }
  return { folder, socket };
}

/**
 * Whether only the account of this installation can answer at this socket (R-273): it and its folder are that account's,
 * nobody else gets in, and no link stands on the way. Throws with the reason when not. A model that is not running has
 * no socket, and that alone is no fault. `account`: whose it must be, this process's own.
 */
export function checkPlace(path: string, account = OWN): Place {
  try {
    const found = placed(path, account);
    alone(withExtraEntries(entriesOf(path, found)));
    return found;
  } catch (e) {
    return notSeen(path, e);
  }
}

const entriesOf = (path: string, { socket }: Place): string[] => [
  dirname(path),
  ...(socket === null ? [] : [path]),
];
const alone = (listed: string | undefined): void => {
  if (listed !== undefined) refuse(listed, 'has access entries for other accounts');
};
function notSeen(path: string, e: unknown): never {
  if (e instanceof XinuError) throw e;
  const code = (e as NodeJS.ErrnoException).code;
  return refuse(dirname(path), code === 'ENOENT' ? 'is not there' : 'cannot be looked at');
}

/** How each place was when its access entries were read last. Whoever changes them changes the time of the inode. */
const proven = new Map<string, string>();
const markOf = ({ folder, socket }: Place): string =>
  [folder, socket].map((s) => (s === null ? '-' : [s.dev, s.ino, s.ctimeMs, s.mode].join(':'))).join(' ');

/**
 * `checkPlace` before each request. Its access entries need another program, so they are read only when the folder or
 * the socket is not the one that was proven, or has changed since; and the daemon goes on meanwhile.
 */
async function checkAgain(path: string, entries: typeof extraEntriesOf): Promise<Place> {
  try {
    const found = placed(path, OWN);
    const mark = markOf(found);
    if (proven.get(path) === mark) return found;
    alone(await entries(entriesOf(path, found)));
    proven.set(path, mark);
    return found;
  } catch (e) {
    return notSeen(path, e);
  }
}

const same = (a: Stats | null, b: Stats | null): boolean =>
  a !== null && b !== null && a.dev === b.dev && a.ino === b.ino;

/**
 * A connection to the model behind a socket. The place is looked at before it is opened and again when it is open, so
 * what answers is what was looked at. Nothing has been sent on it. `entries` reads the access entries.
 */
export async function openSocket(
  path: string,
  signal: AbortSignal,
  entries = extraEntriesOf,
): Promise<Socket> {
  const before = await checkAgain(path, entries);
  const line = connect({ path, signal });
  // An end after this function has nobody else to hear of it.
  line.on('error', () => undefined);
  try {
    await once(line, 'connect');
    const now = placed(path, OWN);
    if (!same(before.folder, now.folder) || !same(before.socket, now.socket))
      refuse(path, 'was exchanged while it was opened');
    return line;
  } catch (e) {
    line.destroy();
    throw e;
  }
}

/** One request on an open connection, with its answer as `fetch` gives it. */
export async function askOn(
  line: Socket,
  url: string,
  o: { method: string; headers: Headers; body?: string; signal: AbortSignal },
): Promise<Response> {
  const { host, pathname, search } = new URL(url);
  const named = host === new URL(ON_A_SOCKET).host ? 'localhost' : host;
  const headers = { ...Object.fromEntries(o.headers), host: named, connection: 'close' };
  const body = o.body ?? '';
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request({
      ...{ createConnection: () => line, method: o.method, path: pathname + search, signal: o.signal },
      headers: { ...headers, ...(body === '' ? {} : { 'content-length': String(Buffer.byteLength(body)) }) },
    });
    req.once('response', resolve);
    // It stays on. Once the answer has begun, the answer tells of an end, and nobody else hears of it here.
    req.on('error', reject);
    req.end(body);
  });
  const given = new Headers();
  for (const [k, v] of Object.entries(res.headersDistinct)) for (const x of v ?? []) given.append(k, x);
  const status = res.statusCode ?? 502;
  const bare = [204, 205, 304].includes(status);
  if (bare) res.resume();
  return new Response(bare ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), {
    status,
    headers: given,
  });
}
