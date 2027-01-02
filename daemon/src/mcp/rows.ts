import type { Json, JsonObject } from '@xinu/proto';
import { sourceRef } from '../connections/registry.ts';
import { accountOf, changeRow, findRow, stateOf } from '../connections/rows.ts';
import type { Account } from '../connections/types.ts';
import type { Reader } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';
import type { ServerWords } from '../policy/registries.ts';
import { signedItem } from '../policy/signed-items.ts';
import type { Row, Tx } from '../store/index.ts';
import type { Definition } from './config.ts';
import type { SignInFacts } from './discovery.ts';
import type { Known } from './entry.ts';
import type { LeftOut, OfferedTool } from './tools.ts';
import { outsideName } from '../policy/outside-name.ts';

/** A server in a sentence of ours: whoever wrote the configuration that the owner pasted has also named it. */
export const called = (s: { label: string }): string => outsideName(s.label);

/** The tools as the server offered them last. */
export interface ToolsNow {
  at: number;
  list: OfferedTool[];
  leftOut: LeftOut[];
  /** It publishes something that can be read. */
  hasResources: boolean;
}
/** What `accounts.config` holds of a server beside `connection`. No secret is in it. */
export interface ServerConfig {
  server: string;
  definition: Definition;
  /** Of the pinned copy with the definition; for a remote server of the definition alone. */
  digest: string;
  signIn?: SignInFacts;
  /** The names of the values that the owner types into the secure form. */
  asks?: string[];
  /** Those of them whose value is a plain word, so that the owner can be told. */
  plain?: string[];
  tools?: ToolsNow;
  /** The binding under which the owner signed the tools. */
  toolsBinding?: number;
  /** What our own list says of this service, as it was when the owner chose it (L36b). */
  entry?: Known;
  /** The files of the copy are not those that were signed. It never starts again. */
  spoiled?: true;
  /** Where one that came with a plug-in wanted to go and may not, so that the owner can say yes to it. */
  refused?: string[];
  /** How many times in a row the weekly look at this service of our own list found nobody there (L36 rule 39). */
  failedProbes?: number;
  /** It is being asked for the first time. Whoever finds this at a start knows that the last one ended in it. */
  connecting?: true;
  /** Of which change of its tools the owner has been told. */
  told?: string;
  /** When it offered other tools than before, within the last hour. */
  changed?: number[];
}
export interface Server extends ServerConfig {
  account: Account;
  id: string;
  space: string;
  /** What the owner calls it. */
  label: string;
}

const KIND = 'mcp';
const PREFIX = 'mcp:';
export const keyOf = (server: string, tool?: string): string =>
  tool === undefined ? `${PREFIX}${server}` : `${PREFIX}${server}:${tool}`;
/**
 * How the labels name what this server has told. After another sign-in it may be another account, so it is another
 * source: what the one before told is not for it.
 */
export const sourceOf = (s: Server): string => sourceRef(s.id, `${s.server}/${String(s.account.binding)}`);
const hostIn = (d: Definition): string =>
  d.kind === 'remote' ? new URL(d.url).host : d.plugIn === undefined ? 'this Mac' : "the bot's own Mac";
/** What the owner calls it, where it is, and as whom it is asked. Its id says nothing of that: a vendor may have chosen it. */
export function wordsOf(s: Server): ServerWords {
  const { definition: d, label, account, entry } = s;
  const signedInAs = account.connection?.shown;
  return {
    ...{ label, host: hostIn(d) },
    ...(signedInAs === undefined ? {} : { signedInAs }),
    ...(entry === undefined ? {} : { listed: true as const }),
  };
}
/** Server and tool of `mcp:<server>` or `mcp:<server>:<tool>`; null for anything else. */
export function partsOfKey(key: string): { server: string; tool: string | null } | null {
  const [, server, tool] = /^mcp:([a-z0-9][a-z0-9-]{0,63})(?::([A-Za-z0-9_.-]{1,128}))?$/.exec(key) ?? [];
  return server === undefined ? null : { server, tool: tool ?? null };
}

/** Whether a bot with this list of tools has the server, or one tool of it. Null: it has no list, and so all of them. */
export const mayUse = (tools: readonly string[] | null, server: string): boolean =>
  tools === null || tools.some((x) => x === '*' || x === keyOf(server) || x.startsWith(`${keyOf(server)}:`));

export function serverOf(a: Account): Server | null {
  const { server, definition, digest } = a.config;
  if (a.kind !== KIND || typeof server !== 'string' || typeof definition !== 'object') return null;
  if (typeof digest !== 'string') return null;
  const config = a.config as unknown as ServerConfig;
  return { ...config, account: a, id: a.id, space: a.space, label: a.label };
}

/** The config of each row as it was read last: a long list of tools would else be read again for every one of them. */
const read = new Map<string, { text: string; config: JsonObject }>();
const KEPT = 100;
function serverIn(row: Row): Server | null {
  const [id, text] = [String(row['id']), String(row['config'])];
  return serverOf(
    accountOf(row, () => {
      const known = read.get(id);
      if (known?.text === text) return known.config;
      const config = JSON.parse(text) as JsonObject;
      const [oldest] = read.keys();
      if (read.size >= KEPT && oldest !== undefined) read.delete(oldest);
      read.set(id, { text, config });
      return config;
    }),
  );
}
/** Every server that has a row, also one that is paused or not connected yet. */
export const allServers = (r: Reader, space?: string): Server[] =>
  r
    .prepare(`SELECT * FROM accounts WHERE kind = '${KIND}' AND (? IS NULL OR space = ?) ORDER BY id`)
    .all([space ?? null, space ?? null])
    .flatMap((x) => serverIn(x) ?? []);
export function findServer(r: Reader, server: string): Server | null {
  const row = r
    .prepare(`SELECT * FROM accounts WHERE kind = '${KIND}' AND json_extract(config, '$.server') = ?`)
    .get([server]);
  return row === undefined ? null : serverIn(row);
}
export const serverById = (r: Reader, accountId: string): Server | null => {
  const a = findRow(r, accountId);
  return a === null ? null : serverOf(a);
};

/** The one way in which this lane writes into a row. What the rest of the row says stays. */
export function changeServer(
  t: Tx,
  clock: Clock,
  accountId: string,
  p: { [K in keyof ServerConfig]?: ServerConfig[K] | undefined },
): void {
  changeRow(t, clock, accountId, { config: p as unknown as JsonObject });
}

// -- What the owner has signed

export interface SignedServer {
  digest: string;
  issuer?: string;
  resource?: string;
  enabled: boolean;
  localSummary: string;
}
export interface SignedTool {
  toolDigest: string;
  localSummary: string;
  description: string;
  effect?: 'read' | 'external_effect';
  setting?: 'allow' | 'always_ask' | 'block';
  readsPrivate: boolean;
}
export const signedServer = (r: Reader, server: string): SignedServer | null =>
  (signedItem(r, 'thing_setting', keyOf(server)) as SignedServer | undefined) ?? null;
export const signedTool = (r: Reader, server: string, tool: string): SignedTool | null =>
  (signedItem(r, 'thing_setting', keyOf(server, tool)) as SignedTool | undefined) ?? null;

/** What the first signature is about, as the row says it now. */
export const factsOf = (s: Server): Pick<SignedServer, 'digest' | 'issuer' | 'resource'> => ({
  digest: s.digest,
  ...(s.signIn === undefined ? {} : { issuer: s.signIn.issuer, resource: s.signIn.resource }),
});
export function isSame(s: Server, i: Pick<SignedServer, 'digest' | 'issuer' | 'resource'>): boolean {
  const now = factsOf(s);
  return now.digest === i.digest && now.issuer === i.issuer && now.resource === i.resource;
}
/** Whether the owner has signed exactly this server, and has not switched it off. */
export function isInForce(r: Reader, s: Server): boolean {
  const i = signedServer(r, s.server);
  return i?.enabled === true && isSame(s, i) && s.spoiled !== true;
}
/** Whether it was ever connected with success. */
export const hasWorked = (s: Server): boolean => stateOf(s.account).inForce > 0;
/** Somebody has signed in, and the access waits in memory for the signature of the owner (L36 rule 34). */
export const isStaged = (s: Server): boolean => stateOf(s.account).staged !== undefined;

/** A tool that a bot can find: signed as the server offers it now, and not blocked. */
export interface OpenTool {
  offered: OfferedTool;
  signed: SignedTool;
}
export function openTool(r: Reader, s: Server, name: string): OpenTool | null {
  const offered = s.tools?.list.find((x) => x.name === name);
  const signed = offered === undefined ? null : signedTool(r, s.server, name);
  if (offered === undefined || signed?.toolDigest !== offered.digest || signed.setting === 'block')
    return null;
  return { offered, signed };
}
export const jsonOf = (v: SignedServer | SignedTool): Json => v as unknown as Json;
