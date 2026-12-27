import { XinuError } from '../errors.ts';
import { MODERN, OPENINGS, type Request, isOfBefore } from '../mcp/client.ts';
import type { RemoteServer } from '../mcp/config.ts';
import { type SignInFacts, published } from '../mcp/discovery.ts';
import { Challenge } from '../mcp/remote.ts';
import type { Http } from '../web/http.ts';
import type { DirectoryEntry } from './directory.ts';
import { ConnectionError } from './oauth.ts';

/** What a probe holds a service against. */
export interface Expected {
  kind: DirectoryEntry['kind'];
  /** Where the server is. Of a closed one it is not asked. */
  at: Pick<RemoteServer, 'url' | 'urlSecretKeys' | 'oauth'>;
  issuer?: string;
  registration?: DirectoryEntry['registration'];
  issAdvertised?: boolean;
  source?: string;
}
export interface ProbeParts {
  http: Http;
  /** Under which name the log of the way out has it. */
  server: string;
  signal: AbortSignal;
  /** The address of our own document, when there is one (rule 37). */
  document?: string | null;
}
/** One thing that is not as our list says. */
export interface Fault {
  what: 'no_answer' | 'elsewhere' | 'redirect' | 'open' | 'no_sign_in' | 'issuer' | 'registration' | 'iss';
  why: string;
}
export interface Probed {
  faults: Fault[];
  /** What the service says of its sign-in today, for one that has one. */
  signIn: SignInFacts | null;
}
/** These say only that our list is not exact any more. A connection that works goes on with them. */
const IS_SMALL: ReadonlySet<Fault['what']> = new Set(['redirect', 'registration', 'iss']);
export const isDead = (p: Probed): boolean => p.faults.some((f) => !IS_SMALL.has(f.what));

const TOTAL_MS = 15_000;
const MAX_BYTES = 64 * 1024;
const fault = (what: Fault['what'], why: string): Fault => ({ what, why });

/**
 * One look at a service without any secret (rule 32). It asks for what is published, and sends the server one question
 * that has to be refused, for nobody has signed in. A server of before may refuse the question itself and not whoever
 * asks, so it gets the one that it knows. Nobody follows a redirect, reads an answer or tries another address.
 */
export async function probe(e: Expected, p: ProbeParts): Promise<Probed> {
  if (e.kind === 'closed') return { faults: await sourceFaults(e.source ?? '', p), signIn: null };
  const met = await knock(e.at.url, p);
  const small = 'what' in met ? [met] : [];
  // A key goes to the one address that was looked at. Of a sign-in, what the origin publishes says whether it is there.
  if (e.kind === 'key')
    return {
      faults: small.map((f) => (f.what === 'redirect' ? { ...f, what: 'elsewhere' } : f)),
      signIn: null,
    };
  if (small.some((f) => f.what !== 'redirect')) return { faults: small, signIn: null };
  try {
    const asked = { ...p, ...(e.registration === undefined ? {} : { recorded: e.registration }) };
    const found = await published(e.at, asked, 'named' in met ? met.named : null);
    if (found === null)
      return {
        faults: [...small, fault('no_sign_in', 'it does not publish where one signs in')],
        signIn: null,
      };
    const { facts, takesDocument, registers } = found;
    // No service says whether an owner can make an app there. Where our list records one, that stays the way.
    const isAsRecorded = { metadata_document: takesDocument, dynamic: registers, own_app: true };
    return {
      signIn: facts,
      faults: [
        ...small,
        ...(facts.issuer === e.issuer ? [] : [fault('issuer', 'it signs people in at another place')]),
        ...(e.registration === undefined || isAsRecorded[e.registration]
          ? []
          : [fault('registration', `it does not offer the registration ${e.registration} any more`)]),
        ...(e.issAdvertised === undefined || e.issAdvertised === facts.issAdvertised
          ? []
          : [fault('iss', 'whether its issuer names itself in an answer is not as it was')]),
      ],
    };
  } catch (x) {
    return { faults: [...small, faultOf(x, p)], signIn: null };
  }
}

/**
 * For a connection that begins (rule 38): what the service says of its sign-in, or the one reason why there is none.
 * Here nothing is small: one fact that is not as our list says, and nothing begins. One that is connected goes on. The
 * recorded way to become known there stays. Only our own document has another in its place, as rule 37 says.
 */
export async function reachable(e: Expected, p: ProbeParts): Promise<SignInFacts | null> {
  const probed = await probe(e, p);
  // Whoever took the place of the service meanwhile gets nothing, and no other address is tried.
  if (probed.faults.some((f) => f.what === 'issuer')) throw new ConnectionError('issuer_changed');
  if (probed.faults.length > 0) throw new ConnectionError('not_available');
  const { signIn } = probed;
  // It takes our document, and there is none and no other way in.
  if (e.registration === 'metadata_document' && signIn?.registration.startsWith('own_app') === true)
    throw new ConnectionError('client_not_accepted');
  return signIn;
}

function faultOf(e: unknown, p: ProbeParts): Fault {
  // Nothing was asked, so the service has not failed.
  if (p.signal.aborted || !(e instanceof XinuError) || e.code === 'paused') throw e;
  const reason = e.details?.['reason'];
  if (reason === 'issuer_changed') return fault('issuer', e.message);
  if (reason === 'not_supported') return fault('no_sign_in', e.message);
  return fault('no_answer', e.message);
}

type Got = Awaited<ReturnType<Http['ask']>>;
/** One question as nobody. What was answered is not read. */
const askAt = (url: URL, { method, params }: Request, p: ProbeParts): Promise<Got> =>
  p.http.ask({
    ...{ url, method: 'POST', signal: p.signal, totalMs: TOTAL_MS, maxBytes: MAX_BYTES },
    headers: {
      ...{ 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      ...(method === OPENINGS.now.method ? { 'mcp-protocol-version': MODERN, 'mcp-method': method } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    ...{ asker: { credentialId: `mcp:${p.server}` }, wants: () => false },
  });

/** Null of `named`: the server refused as it should and did not say where its metadata is. */
async function knock(url: string, p: ProbeParts): Promise<Fault | { named: string | null }> {
  const at = new URL(url);
  let got: Got;
  try {
    got = await askAt(at, OPENINGS.now, p);
    if (isOfBefore(got.status)) got = await askAt(at, OPENINGS.before, p);
  } catch (e) {
    return faultOf(e, p);
  }
  const { status, headers } = got;
  if (status >= 300 && status < 400) return ledAway(headers.location, at);
  if (status === 401 || status === 403)
    return { named: new Challenge('expired', String(headers['www-authenticate'] ?? '')).metadata };
  if (status >= 200 && status < 300) return fault('open', 'it answers without anybody signed in');
  return fault('no_answer', `it answers with the status ${String(status)}`);
}
function ledAway(location: string | undefined, from: URL): Fault {
  return URL.parse(location ?? '', from)?.origin === from.origin
    ? fault('redirect', 'it leads to another address of its own')
    : fault('elsewhere', 'it leads to another origin, where nobody follows');
}

async function sourceFaults(source: string, p: ProbeParts): Promise<Fault[]> {
  try {
    const { status } = await p.http.ask({
      ...{ url: new URL(source), signal: p.signal, totalMs: TOTAL_MS, maxBytes: MAX_BYTES },
      ...{ asker: { credentialId: `mcp:${p.server}` }, wants: () => false },
    });
    return status === 200 ? [] : [fault('no_answer', `its page answers with the status ${String(status)}`)];
  } catch (e) {
    return [faultOf(e, p)];
  }
}

export const expectedOf = (e: DirectoryEntry): Expected => ({
  ...{ kind: e.kind, at: { url: `${e.origin}${e.path}` }, source: e.source },
  ...(e.issuer === undefined ? {} : { issuer: e.issuer }),
  ...(e.registration === undefined ? {} : { registration: e.registration }),
  ...(e.issAdvertised === undefined ? {} : { issAdvertised: e.issAdvertised }),
});
