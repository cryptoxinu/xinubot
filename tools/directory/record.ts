import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { Json, JsonObject } from '../../proto/gen/ts/index.ts';
import { systemClock } from '../../daemon/src/clock.ts';
import { type DirectoryEntry, readEntry } from '../../daemon/src/connections/directory.ts';
import {
  LOOPBACK_PORTS,
  TokenAddress,
  consentAddress,
  discover as addressesOf,
  isIssuer,
  newState,
  newVerifier,
  redirectAddress,
  register,
} from '../../daemon/src/connections/oauth.ts';
import { serviceAsker } from '../../daemon/src/connections/outside.ts';
import type { OAuthRequest } from '../../daemon/src/connections/types.ts';
import { McpClient } from '../../daemon/src/mcp/client.ts';
import { readServer } from '../../daemon/src/mcp/config.ts';
import { discover } from '../../daemon/src/mcp/discovery.ts';
import { RemoteLine } from '../../daemon/src/mcp/remote.ts';
import { readTools } from '../../daemon/src/mcp/tools.ts';
import { withoutProse } from '../../daemon/src/tools/schema.ts';
import type { Http } from '../../daemon/src/web/http.ts';
import { ROOT, isMain } from '../src/lib.ts';
import { withWayOut } from './way-out.ts';

const FILE = join(ROOT, 'daemon', 'src', 'connections', 'directory.json');
const SIGN_IN_MS = 10 * 60_000;
const LIST_MS = 60_000;
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Why this is not started here: it signs in with an account, and no job has one. Null: go on. */
export const refusal = (env: NodeJS.ProcessEnv): string | null =>
  (env['CI'] ?? '') === '' && env['GITHUB_ACTIONS'] === undefined
    ? null
    : 'directory:record signs in with the test account of a maintainer, and never runs in a job';

/**
 * The entry with the tools as they are today (rule 33). Words of ours stay with a tool that did not change by a letter.
 * Those of any other tool are left empty, and with an empty one the entry is refused until a maintainer has read the
 * tool and written them: no word of a vendor gets into the list by itself.
 */
export function withTools(
  entry: JsonObject,
  offered: readonly JsonObject[],
  day: string,
): { entry: JsonObject; toWrite: string[]; leftOut: string[] } {
  const known = Array.isArray(entry['tools']) ? entry['tools'].filter(isObject) : [];
  const { list, leftOut } = readTools(offered, { isRemote: true, clean: (text) => text });
  const toWrite: string[] = [];
  const tools = list.map((x): Json => {
    const before = known.find((k) => k['name'] === x.name && k['toolDigest'] === x.digest);
    if (before !== undefined && before['summary'] !== '' && before['description'] !== '') return before;
    toWrite.push(x.name);
    return {
      ...{ name: x.name, toolDigest: x.digest, summary: '', description: '' },
      // Nothing is held for harmless until somebody has said so.
      ...{ schema: withoutProse(x.schema) as JsonObject, effect: 'external_effect', readsPrivate: true },
    };
  });
  return {
    entry: { ...entry, tools, recorded: day },
    ...{ toWrite, leftOut: leftOut.map((x) => `${x.name}: ${x.why}`) },
  };
}

/** Waits on one of the three ports for the answer of the consent. */
async function answerAt(
  port: number,
  url: string,
  state: string,
): Promise<{ code: string; iss: string | null }> {
  const { promise, resolve, reject } = Promise.withResolvers<{ code: string; iss: string | null }>();
  const server = createServer((req, res) => {
    const at = new URL(req.url ?? '/', `http://127.0.0.1:${String(port)}`);
    const [code, iss] = [at.searchParams.get('code'), at.searchParams.get('iss')];
    res.end('You can close this page.\n');
    if (at.searchParams.get('state') !== state) return;
    if (code === null) reject(new Error('the service said no'));
    else resolve({ code, iss });
  });
  const late = setTimeout(() => reject(new Error('nobody signed in within ten minutes')), SIGN_IN_MS);
  try {
    await new Promise<void>((ready, failed) => {
      server.once('error', failed);
      server.listen({ host: '127.0.0.1', port }, ready);
    });
    console.log(`Sign in with the test account:\n${url}`);
    return await promise;
  } finally {
    clearTimeout(late);
    server.closeAllConnections();
    server.close();
  }
}

/** A sign-in of the test account. The token stays in the memory of this process. */
async function tokenOf(entry: DirectoryEntry, http: Http): Promise<string> {
  const ask = serviceAsker(http);
  const url = `${entry.origin}${entry.path}`;
  const facts = await discover({ url }, { http, server: entry.id, signal: new AbortController().signal });
  if (facts === null || facts.issuer !== entry.issuer) throw new Error('it signs people in at another place');
  const endpoints = await addressesOf(ask, facts.issuer);
  const q: OAuthRequest = { issuer: facts.issuer, resource: facts.resource, scopes: facts.scopes, endpoints };
  const port = LOOPBACK_PORTS[0] ?? 0;
  const redirect = redirectAddress(q, { kind: 'loopback', port });
  const given = process.env['XINU_DIRECTORY_CLIENT_ID'];
  if (given === undefined && endpoints.register === undefined)
    throw new Error('it takes no new programs: give the app of the test account as XINU_DIRECTORY_CLIENT_ID');
  const app =
    given === undefined
      ? await register(ask, endpoints.register ?? '', [redirect])
      : { client_id: given, client_secret: process.env['XINU_DIRECTORY_CLIENT_SECRET'] ?? '' };
  const { client_id: id = '', client_secret: secret = '' } = app;
  const client = { id, endpoints, issuer: facts.issuer, ...(secret === '' ? {} : { secret }) };
  const [state, verifier] = [newState(), newVerifier()];
  const { code, iss } = await answerAt(port, consentAddress(client, q, { redirect, state, verifier }), state);
  if (iss === null ? facts.issAdvertised : !isIssuer(facts.issuer, iss))
    throw new Error('the answer came from another place');
  const tokens = new TokenAddress({ ask, clock: systemClock });
  return (await tokens.exchange(client, q, { code, verifier, redirect })).access;
}

async function toolsOf(entry: DirectoryEntry, http: Http): Promise<JsonObject[]> {
  const { definition } = readServer(
    entry.id,
    { url: `${entry.origin}${entry.path}` },
    { isSecret: () => false },
  );
  if (definition.kind !== 'remote') throw new Error('it is no server elsewhere');
  const key = process.env['XINU_DIRECTORY_KEY'];
  if (entry.kind === 'key' && key === undefined)
    throw new Error('give the key of the test account as XINU_DIRECTORY_KEY');
  const token = entry.kind === 'key' ? null : await tokenOf(entry, http);
  const header = entry.key?.header ?? '';
  const isBare = header.toLowerCase() === 'authorization' && key?.includes(' ') === false;
  const line = new RemoteLine({
    ...{ http, server: entry.id, definition, address: definition.url },
    secrets: key === undefined || header === '' ? {} : { [header]: isBare ? `Bearer ${key}` : key },
    token: token === null ? null : () => Promise.resolve(token),
  });
  const client = new McpClient(line);
  const o = { signal: new AbortController().signal, timeoutMs: LIST_MS };
  await client.connect(o);
  return (await client.tools(o)).given;
}

if (isMain(import.meta.url)) {
  const why = refusal(process.env);
  const id = process.argv[2];
  const all = JSON.parse(readFileSync(FILE, 'utf8')) as JsonObject[];
  const at = all.findIndex((e) => e['id'] === id);
  const raw = all[at];
  if (why !== null || raw === undefined) {
    console.error(why ?? 'directory:record <id>: the list has no such entry. Write its facts into it first');
    process.exit(1);
  }
  const entry = readEntry(raw, { isDraft: true });
  if (entry.kind === 'closed') throw new Error('nobody can connect to it, so it has no tools to look at');
  const offered = await withWayOut((http) => toolsOf(entry, http));
  const made = withTools(raw, offered, new Date().toISOString().slice(0, 10));
  writeFileSync(FILE, `${JSON.stringify(all.with(at, made.entry), null, 2)}\n`);
  for (const x of made.leftOut) console.log(`left out: ${x}`);
  console.log(
    made.toWrite.length === 0
      ? `${entry.id}: every tool is as it was`
      : `${entry.id}: read these tools and write summary, description, effect and readsPrivate: ${made.toWrite.join(', ')}`,
  );
  console.log('End the access of the test account at the service when you are done.');
}
