import { isIP } from 'node:net';
import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import { addressOf } from './address.ts';
import {
  isEnvName,
  isHeaderName,
  isRefusedEnv,
  isRefusedHeader,
  isRefusedProgram,
  isRefusedThere,
  isSecretName,
  looksLikeKey,
} from './env-policy.ts';
import { MOST_ARGS, PLACES_THERE, whyNotThere } from './guest-start.ts';

/** A row of the folders table, and a path in it. */
export interface Place {
  folderId: string;
  relPath: string;
}
interface Common {
  /** Tools that the owner never wants to see, by the server's own names. */
  disabledTools: string[];
  startupTimeoutSec: number;
  toolTimeoutSec: number;
}
/** A server that runs on this Mac as a child of the daemon, or in the bot's own Mac when it came with a plug-in. */
export interface LocalServer extends Common {
  kind: 'local';
  /** `node`, `python3`, or a file of the pinned folder. */
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Entries of the environment whose values are in the bundle. */
  envSecretKeys: string[];
  networkHosts: string[];
  readPaths: Place[];
  writePaths: Place[];
  /** Where the owner keeps it. The daemon runs its own copy. One that came with a plug-in has none. */
  folder?: Place;
  /** It came with this plug-in, so it runs in the bot's own Mac and never on this one (R-729). */
  plugIn?: PlugInPart;
}
/** Which part of which plug-in a server is. Its files are those of this one version. */
export interface PlugInPart {
  id: string;
  /** What the plug-in and the server call themselves. */
  name: string;
  server: string;
  digest: string;
}
export interface RemoteServer extends Common {
  kind: 'remote';
  /** With `<name>` in the place of each part that is a secret, or may be one. */
  url: string;
  /** The names of those parts, whose values are in the bundle. Absent when there is none. */
  urlSecretKeys?: string[];
  headers: Record<string, string>;
  headerSecretKeys: string[];
  oauth?: { clientId?: string; issuer?: string; scopes?: string[] };
}
export type Definition = LocalServer | RemoteServer;
/** What was read from a config, and what the owner still has to type into the secure form. */
export interface ReadServer {
  /** As the config calls it. It becomes a part of the id of the server. */
  name: string;
  definition: Definition;
  /** The entries of the bundle, `env.NAME`, `headers.Name` or `url.name`. */
  asks: string[];
  /** Those of them whose values stood in the address. They go into the key store and nowhere else. */
  pasted: Record<string, string>;
  /** One of the parts that left the address is a key, and not only something that may be one. */
  hasKey: boolean;
}

/** Its value came with the address, so nobody has to type it. */
export const isOfAddress = (entry: string): boolean => entry.startsWith('url.');

export interface ReadOptions {
  /** Whether a value looks like a secret whatever its name is: the redactor. */
  isSecret: (value: string) => boolean;
  /** Whether this is a path in a folder that the owner has opened, which is no key whatever its folders are called. */
  isOpen?: (value: string) => boolean;
  folder?: Place;
  /** The server came with this plug-in, so it starts by the rules of the bot's own Mac. `hosts`: what the owner adds. */
  guest?: { plugIn: PlugInPart; hosts: readonly string[] };
  /** Values that the owner typed for `${NAME}`, and the names of those that are secret. */
  variables?: Record<string, string>;
  secrets?: readonly string[];
}

export const STARTUP_SEC = 20;
const MAX_STARTUP_SEC = 120;
export const TOOL_SEC = 60;
export const MAX_TOOL_SEC = 600;
const MAX_LIST = 100;
const MAX_VALUE = 4096;
const SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VARIABLE = /\$\{([^}]*)\}/g;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

const wrong = (why: string, details?: Record<string, string>): never => {
  throw new XinuError('invalid_argument', why, details);
};
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A name as part of an id: small letters, digits and hyphens. */
export function slugOf(...parts: string[]): string {
  const slug = parts
    .map((p) =>
      p
        .normalize('NFKD')
        .toLowerCase()
        .replaceAll(/\p{M}/gu, '')
        .replaceAll(/[^a-z0-9]+/g, '-')
        .replaceAll(/^-+|-+$/g, ''),
    )
    .filter((p) => p !== '')
    .join('-')
    .slice(0, 64)
    .replace(/-+$/, '');
  return SERVER_NAME.test(slug) ? slug : wrong('this name has no letter or digit that an id can hold');
}

/** The common `mcpServers` object, or one server of it by itself. Nothing in it is started, asked or trusted. */
export function readConfig(given: Json, o: ReadOptions): ReadServer[] {
  if (!isObject(given)) return wrong('this is no configuration of a server');
  const servers = given['mcpServers'];
  if (servers === undefined) return wrong('the configuration has no mcpServers');
  if (!isObject(servers)) return wrong('mcpServers is a list by name');
  const all = Object.entries(servers);
  if (all.length === 0 || all.length > MAX_LIST) wrong(`a configuration has 1 to ${MAX_LIST} servers`);
  const read = all.map(([name, server]) => readServer(slugOf(name), server, o));
  if (new Set(read.map((r) => r.name)).size < read.length) wrong('two servers have the same name');
  return read;
}

export function readServer(name: string, given: Json, o: ReadOptions): ReadServer {
  if (!isObject(given)) return wrong(`${name} is no server`);
  const isLocal = given['command'] !== undefined;
  if (isLocal === (given['url'] !== undefined))
    return wrong(`${name} needs a command or an address, and not both`);
  const asks = new Set<string>();
  const common: Common = {
    disabledTools: texts(given['disabledTools'], 'disabledTools'),
    startupTimeoutSec: seconds(given['startupTimeoutSec'], STARTUP_SEC, MAX_STARTUP_SEC),
    toolTimeoutSec: seconds(given['toolTimeoutSec'], TOOL_SEC, MAX_TOOL_SEC),
  };
  if (isLocal)
    return {
      ...{ name, definition: localOf(given, common, asks, o), asks: [...asks].sort() },
      ...{ pasted: {}, hasKey: false },
    };
  const { definition, pasted, hasKey } = remoteOf(given, common, asks, o);
  return { name, definition, asks: [...asks].sort(), pasted, hasKey };
}

function localOf(given: JsonObject, common: Common, asks: Set<string>, o: ReadOptions): LocalServer {
  const { command } = given;
  if (typeof command !== 'string' || command === '') return wrong('a local server names its command');
  if (o.guest !== undefined) return guestOf(given, command, common, asks, o, o.guest);
  if (isRefusedProgram(command))
    wrong(
      `${command} runs more than the files you approve. Install the server into a folder and name its file`,
    );
  if (command !== 'node' && command !== 'python3') checkInside(command, 'command');
  if (o.folder === undefined)
    return wrong('a local server needs the folder that holds it with everything it uses');
  const args = texts(given['args'], 'args').map((a) => plain(a, 'args', o));
  if (args.some((a, i) => hidesSecret(a, args[i - 1], o)))
    wrong('a secret does not stand among the arguments, where every program of the Mac can read it');
  const { env, envSecretKeys } = environmentOf(given, isRefusedEnv);
  const values = split(env, envSecretKeys, 'env', asks, o);
  const sandbox = given['sandbox'] ?? {};
  if (!isObject(sandbox)) return wrong('sandbox says what the server may reach');
  const networkHosts = hostsOf(texts(sandbox['networkHosts'], 'networkHosts'));
  return {
    ...{ kind: 'local', command, args, env: values, envSecretKeys: [...envSecretKeys].sort(), networkHosts },
    ...{ readPaths: places(sandbox['readPaths']), writePaths: places(sandbox['writePaths']) },
    ...{ folder: checkPlace(o.folder), ...common },
  };
}

function environmentOf(
  given: JsonObject,
  isRefused: (name: string) => boolean,
): { env: Record<string, string>; envSecretKeys: Set<string> } {
  const env = pairs(given['env'], 'env');
  const envSecretKeys = new Set(texts(given['envSecretKeys'], 'envSecretKeys'));
  for (const name of [...Object.keys(env), ...envSecretKeys]) {
    if (!isEnvName(name)) wrong('this is no name of the environment', { name });
    if (isRefused(name)) wrong(`${name} cannot be set for a server`, { name });
  }
  return { env, envSecretKeys };
}
function hostsOf(names: readonly string[]): string[] {
  const all = [...new Set(names.map((h) => h.toLowerCase()))];
  for (const host of all)
    if (isIP(host) !== 0 || !HOST.test(host))
      wrong('each host is one full name, without * and without a bare address', { host });
  return all;
}

/**
 * One that came with a plug-in. Its set-up was written for the Mac of whoever uses it, so what it asks of that Mac is left
 * out: it gets no folder of the owner, and a value that it takes from their surroundings is asked for in the secure form.
 */
function guestOf(
  given: JsonObject,
  command: string,
  common: Common,
  asks: Set<string>,
  o: ReadOptions,
  { plugIn, hosts }: NonNullable<ReadOptions['guest']>,
): LocalServer {
  const why = whyNotThere(command);
  if (why !== null) throw new XinuError('unsupported', why, { reason: 'not_supported' });
  const { env, envSecretKeys } = environmentOf(given, isRefusedThere);
  const named = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, withUsual(v)]));
  for (const [name, value] of Object.entries(named))
    if ([...value.matchAll(VARIABLE)].some(([, v = '']) => !Object.hasOwn(PLACES_THERE, v)))
      envSecretKeys.add(name);
  const here = { ...o, variables: PLACES_THERE };
  const values = split(named, envSecretKeys, 'env', asks, here);
  const args = texts(given['args'], 'args').map((a) => plain(withUsual(a), 'args', here));
  if (args.length > MOST_ARGS) wrong(`it has more than ${MOST_ARGS} arguments`);
  if (args.some((a, i) => hidesSecret(a, args[i - 1], here)))
    wrong('a secret does not stand among the arguments. The plug-in has to take it from its surroundings');
  const sandbox = isObject(given['sandbox']) ? given['sandbox'] : {};
  const said = texts(sandbox['networkHosts'], 'networkHosts');
  const found = [...args, ...Object.values(values)].flatMap(hostsIn);
  return {
    ...{ kind: 'local', command, args, env: values, envSecretKeys: [...envSecretKeys].sort() },
    ...{ networkHosts: hostsOf([...said, ...found, ...hosts]), readPaths: [], writePaths: [], plugIn },
    ...{ disabledTools: common.disabledTools, toolTimeoutSec: common.toolTimeoutSec },
    // Its program may have to be fetched first.
    startupTimeoutSec: MAX_STARTUP_SEC,
  };
}
/** `${NAME:-usual}` has its value with it. */
const withUsual = (text: string): string => text.replaceAll(/\$\{[^}:]*:-([^}]*)\}/g, '$1');
/** The addresses on the web that its set-up names. One in numbers or of this network is none. */
const hostsIn = (text: string): string[] =>
  [...text.matchAll(/https?:\/\/[^\s"'<>,]+/gi)].flatMap(([address]) => {
    const host = URL.canParse(address) ? new URL(address).hostname.toLowerCase() : '';
    return HOST.test(host) ? [host] : [];
  });

function remoteOf(
  given: JsonObject,
  common: Common,
  asks: Set<string>,
  o: ReadOptions,
): Pick<ReadServer, 'pasted' | 'hasKey'> & { definition: RemoteServer } {
  const { type = 'http' } = given;
  if (type !== 'http' && type !== 'streamable-http')
    throw new XinuError('unsupported', 'only servers over Streamable HTTP are reached, not the older kind');
  const { url: address } = given;
  if (typeof address !== 'string') return wrong('a remote server has an address');
  const { url, names: secrets, values: pasted, hasKey } = addressOf(plain(address, 'url', o), o.isSecret);
  for (const name of secrets) asks.add(`url.${name}`);
  const headers = pairs(given['headers'], 'headers');
  const headerSecretKeys = new Set(texts(given['headerSecretKeys'], 'headerSecretKeys'));
  const names = [...Object.keys(headers), ...headerSecretKeys];
  for (const name of names) {
    if (!isHeaderName(name)) wrong('this is no name of a header', { name });
    if (isRefusedHeader(name)) wrong(`the header ${name} cannot be set for a server`, { name });
  }
  if (new Set(names.map((n) => n.toLowerCase())).size < new Set(names).size) wrong('a header is there twice');
  const values = split(headers, headerSecretKeys, 'headers', asks, o);
  for (const v of Object.values(values)) if (!/^[\t\x20-\x7e]*$/.test(v)) wrong('a header is plain text');
  const oauth = oauthOf(given['oauth']);
  return {
    hasKey,
    pasted: Object.fromEntries(Object.entries(pasted).map(([name, value]) => [`url.${name}`, value])),
    definition: {
      ...{ kind: 'remote', url, headers: values, headerSecretKeys: [...headerSecretKeys].sort(), ...common },
      ...(secrets.length === 0 ? {} : { urlSecretKeys: secrets }),
      ...(oauth === undefined ? {} : { oauth }),
    },
  };
}

function oauthOf(given: Json | undefined): RemoteServer['oauth'] {
  if (given === undefined) return undefined;
  if (!isObject(given)) return wrong('oauth says how to sign in');
  const { clientId, issuer, scopes } = given;
  if (issuer !== undefined && (typeof issuer !== 'string' || URL.parse(issuer)?.protocol !== 'https:'))
    return wrong('the issuer is an address with https');
  if (clientId !== undefined && typeof clientId !== 'string') return wrong('the client has an id');
  return {
    ...(clientId === undefined ? {} : { clientId }),
    ...(issuer === undefined ? {} : { issuer }),
    ...(scopes === undefined ? {} : { scopes: texts(scopes, 'scopes') }),
  };
}

/** The plain values. What is secret goes: its name is kept, and the owner types its value into the secure form. */
function split(
  all: Record<string, string>,
  secret: Set<string>,
  area: 'env' | 'headers',
  asks: Set<string>,
  o: ReadOptions,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(all)) {
    const named = [...value.matchAll(VARIABLE)].map((m) => m[1] ?? '');
    const isHidden =
      secret.has(name) ||
      named.some((n) => o.secrets?.includes(n) === true) ||
      (isSecretName(name) && value !== '') ||
      o.isSecret(value) ||
      (looksLikeKey(value) && o.isOpen?.(value) !== true);
    if (isHidden) secret.add(name);
    else values[name] = plain(value, area, o);
  }
  for (const name of secret) asks.add(`${area}.${name}`);
  return values;
}

/** With its variables put in. One that nobody defined is an error and never an empty text. */
function plain(text: string, where: string, o: ReadOptions): string {
  return text.replaceAll(VARIABLE, (_, name: string) => {
    if (o.secrets?.includes(name) === true) return wrong(`the secret ${name} cannot stand in ${where}`);
    const value = o.variables?.[name];
    return value !== undefined && Object.hasOwn(o.variables ?? {}, name)
      ? value
      : wrong(`${name} is used in ${where} and has no value`, { name });
  });
}

function hidesSecret(arg: string, before: string | undefined, o: ReadOptions): boolean {
  if (o.isSecret(arg)) return true;
  const isFile = (v: string): boolean => isPath(v) || o.isOpen?.(v) === true;
  const [, flag, value] = /^--?([\w-]+)=(.+)$/.exec(arg) ?? [];
  if (flag !== undefined && value !== undefined) return isSecretName(flag) && !isFile(value);
  const [, of] = /^--?([\w-]+)$/.exec(before ?? '') ?? [];
  return of !== undefined && isSecretName(of) && !arg.startsWith('-') && !isFile(arg);
}
/** `--key-file ./x` names a file and not the secret itself. */
const isPath = (value: string): boolean => /[/.]/.test(value) && value.length < 64;

const seconds = (v: Json | undefined, unset: number, most: number): number => {
  if (v === undefined) return unset;
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= most
    ? v
    : wrong(`a time limit is 1 to ${most} seconds`);
};
function texts(v: Json | undefined, field: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_LIST) return wrong(`${field} is a list`);
  return v.map((x) => textOf(x, field));
}
function textOf(v: Json | undefined, field: string): string {
  if (typeof v !== 'string' || v.length > MAX_VALUE || /[\0\r\n]/.test(v))
    return wrong(`${field} holds texts of one line`);
  return v;
}
function pairs(v: Json | undefined, field: string): Record<string, string> {
  if (v === undefined) return {};
  if (!isObject(v) || Object.keys(v).length > MAX_LIST) return wrong(`${field} is a list by name`);
  return Object.fromEntries(Object.entries(v).map(([name, value]) => [name, textOf(value, field)]));
}
function places(v: Json | undefined): Place[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_LIST) return wrong('the paths of a server are a list');
  return v.map(checkPlace);
}
export function checkPlace(v: unknown): Place {
  if (!isObject(v)) return wrong('a place is a folder of yours and a path in it');
  const { folderId, relPath } = v;
  if (typeof folderId !== 'string' || folderId === '' || typeof relPath !== 'string')
    return wrong('a place is a folder of yours and a path in it');
  if (relPath !== '') checkInside(relPath, 'the path');
  return { folderId, relPath };
}
/** A path that stays below where it begins, as it is written. */
export function checkInside(path: string, what: string): void {
  const parts = path.replace(/^\.\//, '').split('/');
  if (
    path.startsWith('/') ||
    path.includes('\\') ||
    path.includes('\0') ||
    parts.some((p) => p === '..' || p === '' || p === '.')
  )
    wrong(`${what} stays inside its folder`);
}

/** The origin that a token of this server may go to, and nowhere else. */
export const originOf = (d: RemoteServer): string => new URL(d.url).origin;
/** What is signed for a server without files. */
export const definitionDigest = (d: Definition): string => sha256Hex(canonicalJson(d as unknown as Json));
