import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { LOOPBACK_PORTS } from '../connections/oauth.ts';
import { stateOf } from '../connections/rows.ts';
import type {
  Account,
  Begun,
  ConnectionDescriptor,
  Credentials,
  Entry,
  Identity,
  OAuthRequest,
  LastCredentials,
  Proved,
  SetupGuide,
} from '../connections/types.ts';
import type { Reader } from '../engine/rows.ts';
import type { ConnectionReason } from '../connections/types.ts';
import { guideOf } from '../connections/registry.ts';
import { guideId } from '../connections/directory.ts';
import { type Listed, knownOf } from './entry.ts';
import type { Tx } from '../store/index.ts';
import { toolsOf } from '../policy/settings.ts';
import { type Server, keyOf, mayUse, serverOf } from './rows.ts';

/** The tools that a server showed to access that is tried. `keep` writes them into its row. */
export interface Tried {
  tools: number;
  keep: (t: Tx) => void;
}
/** What the descriptors of servers ask the hub. */
export interface HubPart {
  isSigned(s: Server): boolean;
  /** Whether a sign-in may begin: the server is signed, or our own list knows it well enough. */
  mayAsk(s: Server): boolean;
  prove(s: Server, c: Credentials): Promise<Tried>;
  health(s: Server, c: Credentials): Promise<ConnectionReason | null>;
  catchUp(s: Server, signal: AbortSignal): Promise<void>;
  stop(server: string, reason: string): Promise<void>;
  forget(server: string): Promise<void>;
  waits(r: Reader, s: Server): string | null;
  /** A second row of this server, for somebody else who signed in there. */
  another(t: Tx, s: Server): Pick<Begun, 'config' | 'made'>;
  /** Ends the access where the owner signed in. */
  revoke(s: Server, c: LastCredentials, registration?: Record<string, string>): Promise<void>;
  /** Whether our own list has this service today. */
  isListed(id: string): boolean;
  /** Whether what our own list said of this server was old already when nobody had looked at its tools. */
  isOldNews(s: Server): boolean;
}

const can = {
  reads: ['what its tools bring'],
  asks: ['changes anything with a tool, unless you said "Always" for that tool'],
};
const REMOVE_BY = 'on the page of the service, under connected apps or API keys';

/** What the rows of all servers have in common, whichever way they were added. */
function common(hub: HubPart): Omit<ConnectionDescriptor, 'id' | 'name' | 'signIn'> {
  const of = <T>(a: Account, fn: (s: Server) => Promise<T>, none: T): Promise<T> => {
    const s = serverOf(a);
    return s === null ? Promise.resolve(none) : fn(s);
  };
  return {
    ...{ group: 'other', accountKind: 'mcp', route: 'mcp', can },
    async proof(a, c): Promise<Proved> {
      const s = serverOf(a);
      const seen = s === null ? null : await hub.prove(s, c);
      const n = seen?.tools ?? 0;
      const who = personOf(c.claims());
      return {
        ...{ account: who?.shown ?? a.label, item: `${String(n)} ${n === 1 ? 'tool' : 'tools'}` },
        ...(seen === null ? {} : { keep: seen.keep }),
      };
    },
    // The list of tools is the proof, and what each of them may do is decided by the policy, tool by tool.
    granted: () => Promise.resolve('yes'),
    identity(a, c): Promise<Identity | null> {
      const [s, who] = [serverOf(a), personOf(c.claims())];
      if (s === null || who === null) return Promise.resolve(null);
      // One person at one server is one connection; the same person at another server is another.
      const service = `mcp:${sha256Hex(s.signIn?.resource ?? s.server).slice(0, 16)}`;
      return Promise.resolve({ service, ...who });
    },
    health: (a, c) => of(a, (s) => hub.health(s, c), 'not_supported'),
    catchUp: (a, signal) => of(a, (s) => hub.catchUp(s, signal), undefined),
    stop: (a, reason) => of(a, (s) => hub.stop(s.server, reason), undefined),
    forget: (a) => of(a, (s) => hub.forget(s.server), undefined),
    waits(r, a) {
      const s = serverOf(a);
      return s === null ? null : hub.waits(r, s);
    },
    mayUse(r, a, bot) {
      const s = serverOf(a);
      return s !== null && mayUse(toolsOf(r, bot), s.server);
    },
    isUnsigned(a) {
      const s = serverOf(a);
      return s !== null && !hub.isSigned(s);
    },
    settings(a) {
      const s = serverOf(a);
      return s === null ? null : keyOf(s.server);
    },
    address(a) {
      const d = serverOf(a)?.definition;
      // One that holds a secret is not whole here, so nobody can put it right by a change of it.
      return d?.kind === 'remote' && d.urlSecretKeys === undefined ? d.url : null;
    },
    isOldNews(a) {
      const s = serverOf(a);
      return s !== null && hub.isOldNews(s);
    },
    line(a) {
      const { shown } = stateOf(a);
      const entry = serverOf(a)?.entry;
      const more = [
        ...(shown === undefined || shown === a.label ? [] : [shown]),
        ...(entry === undefined || hub.isListed(entry.id) ? [] : ['no longer in the list']),
      ];
      return more.length === 0 ? a.label : `${a.label} (${more.join(', ')})`;
    },
  };
}
/** A name counts only with whoever gave it, for two places can call two people the same. */
function personOf(claims: JsonObject | null): Pick<Identity, 'principal' | 'tenant' | 'shown'> | null {
  const { iss, sub, email, preferred_username: name } = claims ?? {};
  if (typeof iss !== 'string' || typeof sub !== 'string' || sub === '') return null;
  const shown = [email, name].find((x): x is string => typeof x === 'string' && x !== '');
  return { principal: sub, tenant: iss, shown: shown ?? 'The person who signed in' };
}

/** The ids of a source begin with its kind, so that none of them can be taken for a service of ours. */
export const ADDRESS = 'mcp.address';
export const listedId = (entry: string): string => `mcp.${entry}`;

/** How a server that nobody knows is offered. Its row says by itself whether it wants a sign-in, a key or neither. */
export const addressDescriptor = (hub: HubPart): ConnectionDescriptor => ({
  ...{ ...common(hub), id: ADDRESS, name: 'Add by address', byAddress: true },
  aliases: ['mcp', 'connector', 'server', 'add by address'],
  ...{ signIn: 'oauth', redirect: 'loopback', oauth: () => ({}), removeBy: REMOVE_BY },
});
/** A service of our own list, as the page offers it. What becomes a row of it is looked at first (`McpHub.begin`). */
export const listedDescriptor = (hub: HubPart, l: Listed): ConnectionDescriptor => ({
  ...{ ...common(hub), id: listedId(l.entry.id), name: l.entry.name, group: l.group },
  removeBy: REMOVE_BY,
  ...(l.isClosed === true
    ? { signIn: 'none', isClosed: true }
    : l.signIn === 'oauth'
      ? { signIn: 'oauth', redirect: 'loopback' as const, oauth: () => ({}) }
      : { signIn: 'key', entries: [] }),
  ...(l.guide === undefined ? {} : { registration: l.guide }),
  ...(l.aliases === undefined ? {} : { aliases: l.aliases }),
  ...(l.note === undefined ? {} : { note: l.note }),
  ...(l.entry.recorded === undefined ? { isUntried: true as const } : {}),
  ...knownOf(l).words,
});

/** The descriptor of one row, out of nothing but the row, so that it is there whatever our list says today (rule 31). */
export function descriptorOfRow(hub: HubPart, a: Account): ConnectionDescriptor | null {
  const s = serverOf(a);
  if (s === null) return null;
  const { service, inForce, staged } = stateOf(a);
  // Without a sign-in and without a key there is nothing at the service that the owner could end.
  const hasAccess = s.signIn !== undefined || (s.asks ?? []).length > 0;
  const d = {
    ...{ ...common(hub), id: service, name: a.label },
    another: (t: Tx) => hub.another(t, s),
    ...(hasAccess ? { removeBy: REMOVE_BY } : {}),
    ...s.entry?.words,
  };
  // Before the owner has signed for the server there is nothing to sign in to.
  if (!hub.mayAsk(s) && inForce === 0 && staged === undefined) return { ...d, signIn: 'none' };
  const { signIn, definition, asks = [] } = s;
  if (signIn !== undefined && definition.kind === 'remote')
    return {
      ...{ ...d, signIn: 'oauth', redirect: 'loopback', oauth: () => requestOf(s) },
      ...(['dynamic', 'metadata_document'].includes(signIn.registration) ||
      definition.oauth?.clientId !== undefined
        ? {}
        : { registration: guideFor(s, signIn.registration === 'own_app_secret') }),
      ...(asks.length === 0 ? {} : { keeps: asks }),
      ...(signIn.revocation === undefined
        ? {}
        : { revoke: (_, c, registration) => hub.revoke(s, c, registration) }),
    };
  // The header of a service of our own list is no word for its owner, who has one key.
  if (asks.length > 0) {
    const entries = asks.map(entryOf);
    const isOne = s.entry !== undefined && entries.length === 1;
    return { ...d, signIn: 'key', entries: isOne ? entries.map((e) => ({ ...e, label: 'Key' })) : entries };
  }
  return { ...d, signIn: 'none' };
}
function requestOf(s: Server): OAuthRequest {
  if (s.signIn === undefined || s.definition.kind !== 'remote') return {};
  const { issuer, resource, scopes, issAdvertised, registration, document } = s.signIn;
  const { clientId } = s.definition.oauth ?? {};
  return {
    ...{ issuer, resource, scopes, issAdvertised },
    client:
      clientId !== undefined
        ? { kind: 'metadata_document', url: clientId }
        : document !== undefined
          ? { kind: 'metadata_document', url: document, isOurs: true }
          : { kind: registration === 'dynamic' ? 'dynamic' : 'own_app' },
  };
}
/** The guide of our own list, as long as it is there and asks for all that this service wants. Else the one for any. */
function guideFor(s: Server, hasSecret: boolean): string {
  const own = s.entry === undefined ? undefined : guideOf(guideId(s.entry.id));
  const asks = own?.steps.flatMap((x) => (x.kind === 'enter' ? [x.entry] : [])) ?? [];
  if (own !== undefined && (!hasSecret || asks.includes('client_secret'))) return own.id;
  return hasSecret ? OWN_APP_SECRET.id : OWN_APP.id;
}
/** `env.NAME`, `headers.Name` or `url.name`, as the bundle keeps it. */
const entryOf = (name: string): Entry => ({
  ...{ name, secret: true },
  label: name.startsWith('url.')
    ? `The part of the address that stands as <${name.slice(4)}>`
    : name.replace(/^(?:env|headers)\./, ''),
});

const ADDRESSES = LOOPBACK_PORTS.map((port) => `http://127.0.0.1:${String(port)}`).join('\n');
const ownApp = (id: string, hasSecret: boolean): SetupGuide => ({
  ...{ id, name: 'Your own app', ownedBy: 'organisation', serves: 'one_account', minutes: 10 },
  place: 'the developer page of the service',
  steps: [
    {
      ...{ kind: 'copy', value: ADDRESSES },
      say: 'Make an app on the developer page of the service. It asks where to send you back: give it these addresses.',
    },
    {
      kind: 'enter',
      entry: 'client_id',
      secret: false,
      say: 'Copy the client ID of that app and paste it here.',
    },
    ...(hasSecret
      ? [
          {
            ...{ kind: 'enter' as const, entry: 'client_secret', secret: true },
            say: 'Copy the client secret of that app and paste it here.',
          },
        ]
      : []),
    { kind: 'check', run: 'registration', say: 'Xinu Bot keeps them for this connection alone.' },
  ],
  check: (entered) =>
    Promise.resolve(
      /^[\x21-\x7e]{1,512}$/.test(entered['client_id'] ?? '')
        ? null
        : 'This is not a client ID. Copy it once more.',
    ),
});
export const OWN_APP = ownApp('mcp_own_app', false);
export const OWN_APP_SECRET = ownApp('mcp_own_app_secret', true);
