import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { serverWaits } from '../desk/work-rows.ts';
import { ConnectionError } from '../connections/oauth.ts';
import { isDead, probe } from '../connections/probe.ts';
import { changeRow, findRow, stateOf } from '../connections/rows.ts';
import type { Connections } from '../connections/service.ts';
import type {
  Begun,
  ConnectionDescriptor,
  ConnectionReason,
  Credentials,
  LastCredentials,
} from '../connections/types.ts';
import { type Reader, isPaused } from '../engine/rows.ts';
import type { Action, ActionStates } from '../engine/types.ts';
import type { Logger } from '../log.ts';
import { dropSettings, settingKeysOf } from '../policy/index.ts';
import type { Grants } from '../policy/types.ts';
import { toolsOf } from '../policy/settings.ts';
import type { AuditSink, Clock } from '../ports.ts';
import { type EventRow, type Tx, openOf } from '../store/index.ts';
import type { DeferredSource, FoundTool, Tool, ToolContext } from '../tools/types.ts';
import type { Http } from '../web/http.ts';
import { isIdOnly, isPlainWord } from './address.ts';
import { type Beginning, begin, beside } from './begin.ts';
import { LONGEST_MS, type McpCalls } from './calls.ts';
import { type HubPart, type Tried, addressDescriptor, listedDescriptor, listedId } from './descriptors.ts';
import { isOfAddress } from './config.ts';
import { discover } from './discovery.ts';
import { type Known, type Listed, dayOf, isRecent } from './entry.ts';
import type { Lists } from './lists.ts';
import type { LocalServers } from './local.ts';
import { dropNews, tellOwner } from './notices.ts';
import type { PinnedCopies } from './pinned-copy.ts';
import { type Reach, connectionReason } from './reach.ts';
import { NoServer, NotSent, STOPPED } from './client.ts';
import { Challenge, Elsewhere } from './remote.ts';
import {
  called,
  type Server,
  allServers,
  changeServer,
  findServer,
  hasWorked,
  isInForce,
  isStaged,
  keyOf,
  openTool,
  serverById,
  signedServer,
  mayUse,
  signedTool,
} from './rows.ts';
import type { SignedNow } from './settings.ts';
import type { Sheets } from './sheets.ts';
import { MAX_DESCRIPTION, RESOURCES, plainWords, shownSchema } from './tools.ts';

export interface HubParts extends Omit<Beginning, 'settle' | 'keep' | 'document'> {
  clock: Clock;
  log: () => Logger;
  audit: () => AuditSink;
  grants: () => Pick<Grants, 'revoke' | 'endTool'> | null;
  states: () => Pick<ActionStates, 'supersede'>;
  connections: () => Pick<
    Connections,
    | 'ask'
    | 'use'
    | 'check'
    | 'keep'
    | 'remove'
    | 'pause'
    | 'document'
    | 'reportFailure'
    | 'signed'
    | 'cutOff'
    | 'isUnderWay'
  >;
  http: Http;
  copies: PinnedCopies;
  locals: LocalServers;
  reach: Reach;
  lists: Lists;
  sheets: Sheets;
  calls: McpCalls;
}

/** So many places that a server wanted to go to are kept for the owner to see. */
const MOST_REFUSED = 20;
const WORDS = 200;
const HOUR_MS = 60 * 60_000;
/** So many weekly looks in a row may find nobody (rule 39 of L36). */
const FAILED_PROBES = 3;
/** One line of the prompt for one server: what the owner calls it, and one line of ours. */
export interface ServerLine {
  name: string;
  summary: string;
}

/** Everything of the servers that the owner has added: what is signed, what is asked of them, and what bots find of it. */
export class McpHub implements DeferredSource, HubPart {
  readonly pattern = 'mcp:*';
  readonly timeoutMs = LONGEST_MS;
  readonly #p: HubParts;
  readonly #end = new AbortController();
  #listed: () => readonly Listed[] = () => [];
  /** Until when a single sheet stands, by account. */
  readonly #hours = new Map<string, { cancel(): void }>();
  /** What stood in the address of a new row, on its way into the key store. */
  readonly #keeping = new Map<string, Promise<void>>();
  /** What was begun by a commit and is not over. A stop waits for it. */
  readonly #work = new Set<Promise<void>>();

  constructor(p: HubParts) {
    this.#p = p;
  }

  // -- For bots

  search(_q: string, ctx: ToolContext): Promise<FoundTool[]> {
    return Promise.resolve(
      this.#p.store().readTx((r) =>
        allServers(r, ctx.space).flatMap((s) => {
          if (s.account.state === 'removing' || !isInForce(r, s)) return [];
          const tools = (s.tools?.list ?? []).flatMap((x) => {
            const open = openTool(r, s, x.name);
            if (open === null) return [];
            const { signed, offered } = open;
            const ours = s.entry?.tools.find((e) => e.name === x.name && e.toolDigest === x.digest);
            const theirs = signed.description === '' ? '' : `: ${cut(signed.description)}`;
            return [
              {
                // These very words are signed, so to find them is to read nothing from outside (R-539).
                ...{ name: keyOf(s.server, x.name), operation: 'call', vendorText: false },
                description: `${called(s)}. ${signed.localSummary}${theirs}`,
                parameters: shownSchema(ours?.schema ?? offered.schema),
              },
            ];
          });
          return [...tools, ...this.#published(s)];
        }),
      ),
    );
  }
  #published(s: Server): FoundTool[] {
    if (s.tools?.hasResources !== true || s.toolsBinding === undefined) return [];
    const name = keyOf(s.server, RESOURCES);
    const what = `${called(s)} resources: files and pages that it publishes`;
    const address = { type: 'object', properties: { uri: { type: 'string' } }, required: ['uri'] };
    return [
      { name, operation: 'list', description: `${what}, as a list`, parameters: {}, vendorText: false },
      {
        name,
        operation: 'read',
        description: `${what}, one of them`,
        parameters: address,
        vendorText: false,
      },
    ];
  }
  resolve(name: string, ctx: ToolContext): Promise<Tool | null> {
    return Promise.resolve(this.#p.calls.resolve(name, ctx));
  }
  precheck(a: Action): Promise<void> {
    return this.#p.calls.precheck(a);
  }

  /** The servers of one space that this bot may use, by the names that the owner gave them (rule 18). */
  servers({ bot, space }: { bot: string; space: string }): Promise<ServerLine[]> {
    return Promise.resolve(
      this.#p.store().readTx((r) => {
        const list = toolsOf(r, bot);
        return allServers(r, space).flatMap((s) => {
          const signed = signedServer(r, s.server);
          const isOn = signed !== null && s.account.state !== 'removing' && isInForce(r, s);
          if (!isOn || !mayUse(list, s.server) || s.toolsBinding === undefined) return [];
          return [{ name: plainWords(s.label, 40), summary: signed.localSummary }];
        });
      }),
    );
  }

  // -- For Connections

  /** The services that this build knows by itself (L36b). They are read when they are asked for. */
  directory(list: () => readonly Listed[]): void {
    this.#listed = list;
  }
  offered(): ConnectionDescriptor[] {
    return [addressDescriptor(this), ...this.#listed().map((l) => listedDescriptor(this, l))];
  }
  isListed(id: string): boolean {
    return this.#listed().some((l) => l.entry.id === id);
  }
  isOldNews({ entry, toolsBinding }: Server): boolean {
    // Of one that nobody has tried there is no news, old or new.
    if (entry?.recorded === undefined || toolsBinding !== undefined) return false;
    return !isRecent(entry, this.#p.clock.now());
  }
  /** `definition`: null for a service of our own list. */
  async begin(
    definition: Json | null,
    q: { service: string; space: string; label?: string },
  ): Promise<Begun> {
    const settle = (t: Tx, s: Server): void => void this.#p.sheets.settle(t, s);
    const keep = (t: Tx, id: string, values: Record<string, string>): void =>
      void openOf(t).afterCommit.push(() => this.#begin(() => this.#keep(id, values)));
    const p = { ...this.#p, settle, keep, document: () => this.#p.connections().document };
    if (definition !== null) return begin(p, definition, q, this.#end.signal);
    const found = this.#listed().find((l) => listedId(l.entry.id) === q.service);
    if (found === undefined)
      throw new XinuError('invalid_argument', 'this needs the address of a server', { field: 'definition' });
    if (found.isClosed === true) throw new ConnectionError('not_supported');
    const listed = this.#p.store().readTx((r) => ({ ...found, entry: this.#tried(r, found.entry) }));
    const given = { mcpServers: { [listed.entry.id]: listed.server } };
    return begin(p, given, q, this.#end.signal, listed);
  }
  /**
   * A service that nobody of ours has tried is tried by the first sign-in of the owner (R-587). While that connector works
   * as it was signed, the tools which the owner let go on there are what our list knows of the service, so another account
   * of it takes one signature. That one shows each of them again, and "Always" is not taken along.
   */
  #tried<E extends Listed['entry'] | Known>(r: Reader, e: E): E {
    if (e.recorded !== undefined) return e;
    for (const s of allServers(r)) {
      const isThis = s.entry?.id === e.id && s.entry.origin === e.origin && s.signIn?.issuer === e.issuer;
      const isProven = s.toolsBinding !== undefined && s.toolsBinding === s.account.binding;
      if (!isThis || !isProven || s.account.state !== 'ok' || !isInForce(r, s)) continue;
      const tools = (s.tools?.list ?? []).flatMap(({ name, digest, schema }) => {
        const signed = openTool(r, s, name)?.signed;
        if (signed === undefined) return [];
        const { localSummary: summary, description, effect = 'external_effect', readsPrivate } = signed;
        return [{ name, toolDigest: digest, summary, description, schema, effect, readsPrivate }];
      });
      if (tools.length > 0) return { ...e, tools, recorded: dayOf(this.#p.clock.now()) };
    }
    return e;
  }
  another(t: Tx, s: Server): Pick<Begun, 'config' | 'made'> {
    const entry = s.entry === undefined ? {} : { entry: this.#tried(t, s.entry) };
    const settle = (tx: Tx, made: Server): void => void this.#p.sheets.settle(tx, made);
    return beside({ ...this.#p, settle }, t, { ...s, ...entry });
  }
  /** When the key store is away the form asks for the value, as it does for any other. */
  async #keep(id: string, values: Record<string, string>): Promise<void> {
    const work = this.#p.connections().keep(id, values);
    this.#keeping.set(id, work);
    await work.finally(() => this.#keeping.delete(id));
  }
  isSigned(s: Server): boolean {
    return this.#p.store().readTx((r) => isInForce(r, s));
  }
  mayAsk(s: Server): boolean {
    return this.#p.store().readTx((r) => this.#p.sheets.mayAsk(r, s));
  }
  /** Signed, or known to our own list and never read: its one sheet needs the tools first. */
  #mayRead(s: Server): boolean {
    return this.isSigned(s) || (s.tools === undefined && this.mayAsk(s));
  }
  waits(r: Reader, s: Server): string | null {
    return this.#p.sheets.waiting(r, s);
  }

  /** Asks for the list of tools with what is being tried. Gives what it saw, or why it does not work. */
  async prove(s: Server, c: Credentials): Promise<Tried> {
    if (!this.mayAsk(s)) throw new ConnectionError('setup_incomplete');
    try {
      return await this.#tries(s, c);
    } catch (e) {
      // Whoever ended it knows why, and it says nothing of the server.
      if (c.signal?.aborted === true) throw e;
      throw this.#unproven(s, e);
    }
  }
  /** Whatever happened, the row gets a reason that the owner can do something with. */
  #unproven(s: Server, e: unknown): unknown {
    // It is stopped at once, and what the stop says may come first.
    const isSpoiled = this.#p.store().readTx((r) => serverById(r, s.id)?.spoiled === true);
    if (isSpoiled) return new ConnectionError('files_changed');
    if (this.#end.signal.aborted || (e instanceof XinuError && (e.code === 'paused' || isStopped(e))))
      return e;
    const worked = hasWorked(s);
    if (e instanceof Elsewhere && !worked)
      return e.host === null
        ? new ConnectionError('no_server')
        : new ConnectionError('moved', { leadsTo: e.host });
    if (e instanceof NoServer && s.definition.kind === 'remote')
      return new ConnectionError(worked ? 'server_unreachable' : 'no_server');
    const known = connectionReason(e);
    if (known !== null) return known;
    if (e instanceof XinuError) {
      const reason = e.details?.['reason'];
      // Without a sandbox this Mac runs no server, and the row says so.
      if (e.code === 'sandbox_unavailable') return new ConnectionError('not_supported');
      if (e instanceof NotSent && e.code === 'not_found') return new ConnectionError('folder_closed');
      if (reason === 'redirect') return new ConnectionError('server_unreachable');
      // The guarded way out goes to no such address.
      if (e instanceof NotSent && e.code === 'policy_blocked') return new ConnectionError('no_server');
    }
    this.#p.log().error('mcp.prove', e, { server: s.server });
    return new ConnectionError('bad_answer');
  }
  async #tries(s: Server, c: Credentials): Promise<Tried> {
    // The owner looks at it now, so whatever kept it from starting is over.
    this.#p.locals.forgive(s.server);
    if (!hasWorked(s)) this.#noteTry(s.id, true);
    try {
      const { reach, lists } = this.#p;
      const signal = this.#until(c);
      // The next use of a new account begins from nothing.
      reach.forget(s.server);
      const seen = await reach.use(s, c, { signal, isTried: true }, (client) =>
        lists.look(s, client, { signal }),
      );
      const plain = keysOf(s).filter((name) => isPlainWord(c.entry(name) ?? ''));
      const keep = (t: Tx): void => {
        seen.keep(t);
        this.#notePlain(t, s.id, plain);
      };
      return { tools: seen.tools, keep };
    } catch (e) {
      if (isForbidden(e) && s.signIn === undefined && keysOf(s).length > 0)
        throw new ConnectionError('key_rejected');
      if (e instanceof Challenge && s.signIn === undefined) {
        const wantsBoth = await this.#wantsSignIn(s, c, e.metadata);
        throw new ConnectionError(
          wantsBoth || (s.asks ?? []).length === 0 ? 'setup_incomplete' : 'key_rejected',
        );
      }
      throw e;
    } finally {
      if (!hasWorked(s)) this.#noteTry(s.id, undefined);
    }
  }
  /** Which of its keys, that work, are words of everybody: such a one cannot be kept out of answers well. */
  #notePlain(t: Tx, accountId: string, names: string[]): void {
    const now = serverById(t, accountId);
    if (now === null || (now.plain ?? []).join() === names.join()) return;
    changeServer(t, this.#p.clock, accountId, { plain: names.length === 0 ? undefined : names });
  }
  /** A server whose answer ends Xinu Bot would else end it again at each start, before the owner can remove it. */
  #noteTry(accountId: string, connecting: true | undefined): void {
    this.#p.store().tx((t) => {
      if (findRow(t, accountId) !== null) changeServer(t, this.#p.clock, accountId, { connecting });
    });
  }
  /** Only the owner tries it again. */
  #interrupted(): void {
    this.#p.store().tx((t) => {
      for (const s of allServers(t)) {
        if (s.connecting !== true) continue;
        changeServer(t, this.#p.clock, s.id, { connecting: undefined });
        if (s.account.state !== 'removing')
          changeRow(t, this.#p.clock, s.id, { connection: { reason: 'interrupted' } });
      }
    });
  }
  /**
   * It said that nobody has to sign in, and now it wants that. The owner is shown where, before anything goes there.
   * With a key it does so only when it names the place itself and has never worked: else the key is wrong.
   */
  async #wantsSignIn(s: Server, c: Credentials, named: string | null): Promise<boolean> {
    const { definition, asks = [] } = s;
    if (definition.kind !== 'remote') return false;
    if (asks.length > 0 && (named === null || hasWorked(s) || !asks.every(isOfAddress))) return false;
    const signIn = await discover(definition, this.#asking(s, c), named).catch((e: unknown) => {
      if (asks.length === 0) throw e;
      return null;
    });
    // It has the key by now, and what it says here is stored and shown.
    if (signIn === null || this.#p.reach.keyOf(s, c).isIn(JSON.stringify(signIn))) return false;
    this.#p.reach.forget(s.server);
    this.#p.store().tx((t) => {
      if (findRow(t, s.id) !== null)
        changeServer(t, this.#p.clock, s.id, { signIn, tools: undefined, toolsBinding: undefined });
    });
    return true;
  }

  async health(s: Server, c: Credentials): Promise<ConnectionReason | null> {
    // What nobody has signed is not asked, and a server that was switched off is well.
    if (!this.#mayRead(s)) return null;
    if (s.definition.kind === 'local') {
      // It has a sheet and a card of its own, and no sign-in would make it better.
      await this.#isIntact(s);
      return null;
    }
    try {
      if (s.signIn !== undefined && s.definition.oauth?.issuer === undefined) await this.#sameIssuer(s, c);
      await this.#refresh(s, c, this.#until(c));
      return null;
    } catch (e) {
      if (e instanceof Challenge && s.signIn === undefined) {
        await this.#wantsSignIn(s, c, e.metadata);
        return (s.asks ?? []).length > 0 ? 'key_rejected' : 'setup_incomplete';
      }
      const met = connectionReason(e);
      if (met === null) throw e;
      return met.reason;
    }
  }
  /** Where the owner signs in is what they have signed, whatever the server publishes later (rule 16). */
  async #sameIssuer(s: Server, c: Credentials): Promise<void> {
    if (s.definition.kind !== 'remote' || s.signIn === undefined) return;
    const now = await discover(s.definition, this.#asking(s, c));
    if (now === null) return;
    if (now.issuer !== s.signIn.issuer || now.resource !== s.signIn.resource)
      throw new ConnectionError('issuer_changed');
  }

  /** For whoever reads what this server publishes. */
  #asking({ server }: Server, c: Pick<Credentials, 'signal'> = {}) {
    const { http, connections } = this.#p;
    return { http, server, signal: this.#until(c), document: connections().document };
  }
  /** Until this process stops, or the owner pauses or removes the account that is asked for. */
  #until({ signal }: Pick<Credentials, 'signal'>): AbortSignal {
    return signal === undefined ? this.#end.signal : AbortSignal.any([this.#end.signal, signal]);
  }

  /**
   * Every week, from outside and without a secret, each service of our own list that is connected (L36 rule 39). It is
   * held against what the owner signed: a list that came with a later build says nothing of it.
   */
  async probeListed(): Promise<void> {
    const all = this.#p
      .store()
      .readTx((r) => (isPaused(r) ? [] : allServers(r).filter((s) => s.entry !== undefined && isAtWork(s))));
    for (const s of all) {
      if (this.#end.signal.aborted) return;
      await this.#probe(s).catch((e: unknown) => {
        // A pause meanwhile says nothing of the service.
        if (this.#end.signal.aborted || (e instanceof XinuError && e.code === 'paused')) return;
        this.#p.log().error('mcp.probe', e, { server: s.server });
      });
    }
  }
  async #probe(s: Server): Promise<void> {
    const { definition, signIn } = s;
    if (definition.kind !== 'remote') return;
    const kind = signIn === undefined ? 'key' : 'oauth';
    const issuer = signIn === undefined ? {} : { issuer: signIn.issuer };
    const probed = await probe({ kind, at: definition, ...issuer }, this.#asking(s));
    const isMoved = probed.faults.some((f) => f.what === 'issuer');
    const failed = this.#p.store().tx((t) => {
      const now = serverById(t, s.id);
      // Of another sign-in since, this look says nothing.
      if (now === null || !isAtWork(now) || now.account.binding !== s.account.binding) return null;
      const n = isDead(probed) && !isMoved ? (now.failedProbes ?? 0) + 1 : 0;
      if (n !== (now.failedProbes ?? 0))
        changeServer(t, this.#p.clock, s.id, { failedProbes: n === 0 ? undefined : n });
      return n;
    });
    if (failed === null) return;
    const { inForce } = stateOf(s.account);
    if (isMoved) this.#p.connections().reportFailure(s.id, 'issuer_changed', undefined, inForce);
    else if (failed >= FAILED_PROBES)
      this.#p.connections().reportFailure(s.id, 'server_unreachable', undefined, inForce);
  }

  /** By RFC 7009: first the token that brings new ones, and then the one in use. */
  async revoke(s: Server, c: LastCredentials, registration?: Record<string, string>): Promise<void> {
    const { definition, signIn } = s;
    if (signIn?.revocation === undefined || definition.kind !== 'remote') return;
    const { revocation: url } = signIn;
    const { client_id: known, client_secret: secret } = registration ?? {};
    const id = definition.oauth?.clientId ?? known ?? signIn.document;
    const end = async (token: string, hint: string): Promise<boolean> => {
      const form = {
        ...{ token, token_type_hint: hint },
        ...(id === undefined ? {} : { client_id: id }),
        ...(secret === undefined || secret === '' ? {} : { client_secret: secret }),
      };
      return (await this.#p.connections().ask({ url, form })).status === 200;
    };
    const refresh = c.refresh();
    if (refresh !== undefined && !(await end(refresh, 'refresh_token')))
      throw new ConnectionError('server_unreachable');
    // An issuer need not end this one by itself: without the other it is over soon anyway.
    if (!(await end(await c.token(), 'access_token')) && refresh === undefined)
      throw new ConnectionError('server_unreachable');
  }

  async catchUp(s: Server, ends: AbortSignal): Promise<void> {
    // A sign-in has just read the list. A pause and a stop have marked it as old.
    if (!this.#mayRead(s) || !this.#p.lists.isStale(s.server)) return;
    const end = AbortSignal.any([this.#end.signal, ends]);
    await this.#p.connections().use(s.id, s.space, (c, signal) => this.#refresh(s, c, signal), end);
  }
  async #refresh(s: Server, c: Credentials, signal: AbortSignal): Promise<void> {
    const { reach, lists } = this.#p;
    reach.forget(s.server);
    await reach.use(s, c, { signal }, (client) => lists.refresh(s, client, { signal }));
  }

  async stop(server: string, reason: string): Promise<void> {
    this.#p.lists.flag(server);
    this.#p.reach.forget(server);
    this.#p.calls.forget(server);
    await this.#p.locals.stop(server, reason);
  }
  /** Rule 26: nothing of it stays, but for its name in a list of a bot, which gives nothing by itself. */
  async forget(server: string): Promise<void> {
    await this.stop(server, 'removed');
    this.#p.store().tx((t) => this.#dropSigned(t, server));
    await this.#p.copies.remove(server, 'server');
  }
  #dropSigned(t: Tx, server: string): void {
    const key = keyOf(server);
    this.#p.changes().offer(t, key, []);
    dropNews(t, [server]);
    dropSettings(t, settingKeysOf(t, key));
    const its = [key, key.length + 1, `${key}:`];
    this.#endGrants(t, '(tool = ? OR substr(tool, 1, ?) = ?)', its, 'connector_removed');
    this.#audit(t, server, 'removed');
  }

  // -- What follows from a change

  /** In the transaction in which the owner has signed something of these servers. */
  signed(t: Tx, servers: readonly SignedNow[], deviceId: string): void {
    for (const { server, tools, others } of servers) {
      for (const tool of others) this.#isOther(t, keyOf(server, tool));
      const s = findServer(t, server);
      if (s === null) continue;
      // Not there: what was signed of it was never the owner's word, and was taken back (R-541).
      const isOff = signedServer(t, server)?.enabled !== true;
      this.#audit(t, server, isOff ? 'off' : 'signed', { tools: tools.length, deviceId });
      if (isOff) {
        openOf(t).afterCommit.push(() => this.#begin(() => this.stop(server, 'off')));
        continue;
      }
      if (!isInForce(t, s)) continue;
      this.#replaces(t, s);
      const isSeen = s.tools !== undefined && (hasWorked(s) || isStaged(s));
      if (isSeen && this.#isAllConfirmed(t, s, tools) && s.toolsBinding !== s.account.binding)
        changeServer(t, this.#p.clock, s.id, { toolsBinding: s.account.binding });
      if (isStaged(s)) openOf(t).afterCommit.push(() => this.#begin(() => this.#take(s.id, deviceId)));
      else if (isReady(s) || isUnread(s))
        openOf(t).afterCommit.push(() => this.#begin(() => this.#connect(s.id, deviceId)));
    }
  }
  /** The same server of the same plug-in, added before with other files or for other places, ends with this signature. */
  #replaces(t: Tx, { id, space, definition: d }: Server): void {
    const { plugIn } = d.kind === 'local' ? d : {};
    if (plugIn === undefined) return;
    this.#ends(t, plugIn.id, (s, server) => s.id !== id && s.space === space && server === plugIn.server);
  }
  /** The plug-in is removed, and so are the connections of its servers. */
  withoutPlugIn(t: Tx, id: string): void {
    this.#ends(t, id, () => true);
  }
  #ends(t: Tx, id: string, which: (s: Server, server: string) => boolean): void {
    for (const s of allServers(t)) {
      const { plugIn } = s.definition.kind === 'local' ? s.definition : {};
      if (plugIn?.id === id && s.account.state !== 'removing' && which(s, plugIn.server))
        this.#p.connections().remove(t, s.id);
    }
  }
  /** "Always" was said of what the tool was, and so was every question that still waits (R-539). */
  #isOther(t: Tx, tool: string): void {
    this.#p.grants()?.endTool(t, tool, 'tool_changed');
    const waiting = t.prepare("SELECT id FROM actions WHERE tool = ? AND state = 'proposed' ORDER BY id");
    for (const { id } of waiting.all([tool])) this.#p.states().supersede(t, String(id), 'tool_changed');
  }
  #endGrants(t: Tx, where: string, of: (string | number)[], reason: string): void {
    const grants = t.prepare(`SELECT id FROM grants WHERE state <> 'revoked' AND ${where} ORDER BY id`);
    for (const { id } of grants.all(of)) this.#p.grants()?.revoke(t, String(id), reason);
  }
  /** What the owner had let go for the account before is confirmed for this one, all of it (rule 32). */
  #isAllConfirmed(r: Reader, s: Server, now: readonly string[]): boolean {
    return (s.tools?.list ?? []).every(
      (x) => now.includes(x.name) || signedTool(r, s.server, x.name)?.setting !== 'allow',
    );
  }
  /** A server that wants neither a sign-in nor a key that has yet to be typed, or has them, is there once it is signed. */
  async #connect(accountId: string, deviceId: string): Promise<void> {
    await this.#keeping.get(accountId)?.catch(() => undefined);
    try {
      await this.#p.connections().check(accountId, { deviceId, clientOpId: `mcp.${accountId}` });
    } catch (e) {
      // The row says what is wrong, and the owner can try again there.
      if (!(e instanceof XinuError)) throw e;
      this.#p.log().info('mcp.connect', { account: accountId, code: e.code });
    }
  }

  /** The access that waited for this signature is stored and works from now on. When it cannot, nothing was signed. */
  async #take(accountId: string, deviceId: string): Promise<void> {
    try {
      await this.#p.connections().signed(accountId);
    } catch (e) {
      this.#p.log().error('mcp.take', e, { account: accountId });
      this.#p.store().tx((t) => {
        const s = serverById(t, accountId);
        if (s !== null) this.#comesToNothing(t, s);
      });
      return;
    }
    const now = this.#p.store().readTx((r) => serverById(r, accountId));
    if (now !== null && isUnread(now)) await this.#connect(accountId, deviceId);
  }
  /**
   * The owner has signed, and the access is gone: the process ended in between, or the key store took nothing. What was
   * signed was for whoever had signed in and for what they saw, so the next sign-in has a sheet of its own. The note of
   * the access goes together with the word to the owner that it may still be at the service.
   */
  #comesToNothing(t: Tx, s: Server): void {
    if (!isStaged(s) || hasWorked(s) || s.account.state === 'removing') return;
    this.#p.connections().cutOff(t, s.id);
    dropSettings(t, settingKeysOf(t, keyOf(s.server)));
    changeServer(t, this.#p.clock, s.id, { tools: undefined, toolsBinding: undefined });
    const { reason = 'interrupted' } = stateOf(s.account);
    changeRow(t, this.#p.clock, s.id, { connection: { staged: undefined, shown: undefined, reason } });
    this.#audit(t, s.server, 'not_taken');
  }

  /** What was committed: a sheet is always what is wanted now. */
  saw(events: readonly EventRow[]): void {
    const accounts = new Set<string>();
    const declined: string[] = [];
    let isAll = false;
    for (const { type, payload } of events) {
      if (type === 'connection.changed') accounts.add((payload as { accountId: string }).accountId);
      if (type === 'bot.changed') isAll = true;
      if (type !== 'proposal.resolved') continue;
      const { id, state } = (payload as { proposal: { id: string; state: string } }).proposal;
      isAll = true;
      if (state === 'rejected') declined.push(id);
    }
    if (!isAll && accounts.size === 0) return;
    this.#begin(() => {
      this.settle(isAll ? undefined : accounts, declined);
      return this.#tidyFiles(accounts);
    });
  }
  /** Without `accounts`: every server, as at a start. */
  settle(accounts?: ReadonlySet<string>, declined: readonly string[] = [], isStart = false): void {
    const { store, sheets } = this.#p;
    store().tx((t) => {
      for (const id of declined) this.#notWanted(t, id);
      const all = allServers(t).filter((s) => accounts?.has(s.id) ?? true);
      for (const s of all) if (!this.#isGivenUp(t, s, isStart)) sheets.settle(t, s);
      for (const server of this.#orphans(t)) this.#dropSigned(t, server);
      // The owner has let it go on.
      dropNews(
        t,
        all.filter((s) => !s.account.paused).map((s) => s.server),
        ['connector_restless'],
      );
    });
  }
  /** A sign-in that waits for its one signature is given up after an hour and at a start (rule 4, L36 rule 34). */
  #isGivenUp(t: Tx, s: Server, isStart: boolean): boolean {
    const { clock, connections } = this.#p;
    if (s.account.state === 'removing') return false;
    if (isStart && this.#isCutOff(s)) {
      if (signedServer(t, s.server) !== null) this.#comesToNothing(t, s);
      else connections().remove(t, s.id);
      return true;
    }
    const ends = this.#endOfHour(t, s);
    if (ends === null) return false;
    const left = ends - clock.now();
    if ((isStart && !isStaged(s)) || left <= 0) {
      connections().remove(t, s.id);
      return true;
    }
    if (!this.#hours.has(s.id))
      this.#hours.set(
        s.id,
        clock.setTimer(left, () => {
          this.#hours.delete(s.id);
          this.#begin(() => Promise.resolve(this.settle(new Set([s.id]))));
        }),
      );
    return false;
  }
  /** Whose access was in the memory of a process that is over. */
  #isCutOff(s: Server): boolean {
    return isStaged(s) && !this.#p.connections().isUnderWay(s.id);
  }
  /** Until when the one signature of a new service is waited for. Null: it waits for none. */
  #endOfHour(r: Reader, s: Server): number | null {
    const { staged } = stateOf(s.account);
    const at = staged?.at ?? (hasWorked(s) ? s.tools?.at : undefined);
    // Once the owner has signed its tools it is theirs, whatever they take back later.
    const isNew =
      (s.entry !== undefined || staged !== undefined) &&
      s.toolsBinding === undefined &&
      signedServer(r, s.server) === null;
    return !isNew || at === undefined ? null : at + HOUR_MS;
  }
  /**
   * Why nothing can be signed of this server now, or null. It is asked in the transaction of the signature, for a timer
   * can be late, as after a sleep of this Mac, and an answer can come before this part has put in order what the last
   * process left.
   */
  refuses(r: Reader, s: Server): string | null {
    if (s.account.state === 'removing') return null;
    if (this.#isCutOff(s)) return 'the sign-in was cut off before you signed. Sign in again';
    const ends = this.#endOfHour(r, s);
    if (ends === null || ends > this.#p.clock.now()) return null;
    // This transaction comes to nothing, so what is over goes in the next one.
    this.#begin(async () => {
      await Promise.resolve();
      this.settle(new Set([s.id]));
    });
    return 'the hour for this signature is over. Sign in again';
  }
  /** The owner said no to a server that never was theirs: nothing of it stays (rule 4). */
  #notWanted(t: Tx, proposalId: string): void {
    const row = t.prepare('SELECT source FROM proposals WHERE id = ?').get([proposalId]);
    const { about } = JSON.parse(String(row?.['source'] ?? '{}')) as { about?: unknown };
    const server = typeof about === 'string' && about.startsWith('mcp:') ? about.slice(4) : null;
    const s = server === null ? null : findServer(t, server);
    if (s === null || s.account.state === 'removing' || signedServer(t, s.server) !== null) return;
    this.#p.connections().remove(t, s.id);
  }
  /** Servers of which something is signed and that have no row. */
  #orphans(t: Tx): string[] {
    const named = settingKeysOf(t, 'mcp').map((key) => key.split(':')[1] ?? '');
    const offered = t
      .prepare(
        `SELECT json_extract(source, '$.about') AS about FROM proposals
         WHERE kind = 'rule' AND state = 'open' AND json_extract(source, '$.about') LIKE 'mcp:%'`,
      )
      .all()
      .map((x) => String(x['about']).slice(4));
    return [...new Set([...named, ...offered])].filter(
      (server) => server !== '' && findServer(t, server) === null,
    );
  }
  /** The copies of rows that went without a removal, as one that nobody finished. */
  async #tidyFiles(accounts: ReadonlySet<string>): Promise<void> {
    const isGone = this.#p.store().readTx((r) => [...accounts].some((id) => findRow(r, id) === null));
    if (isGone) await this.tidyCopies();
  }
  async tidyCopies(): Promise<void> {
    for (const server of await this.#p.copies.claimed()) {
      const isKnown = this.#p.store().readTx((r) => findServer(r, server) !== null);
      if (!isKnown && !this.#p.ids.isBegun(server)) await this.#p.copies.remove(server, 'server');
    }
  }

  // -- At a start, and from the parts below

  async start(): Promise<void> {
    this.#interrupted();
    this.settle(undefined, [], true);
    await this.tidyCopies();
    const all = this.#p.store().readTx((r) => allServers(r).filter((s) => isInForce(r, s)));
    for (const s of all) {
      if (this.#end.signal.aborted) return;
      if (s.account.state === 'removing') continue;
      if (s.definition.kind === 'local' && !(await this.#isIntact(s))) continue;
      // A crash can have come between the signature and the first connection.
      const isOff = s.account.paused || stateOf(s.account).reason === 'interrupted';
      if (isOff || !(isReady(s) || isUnread(s))) continue;
      if (
        s.definition.kind === 'local' &&
        s.definition.plugIn !== undefined &&
        serverWaits(this.#p.store(), this.#p.clock)
      )
        continue;
      this.#begin(() => this.#connect(s.id, 'host'));
    }
  }
  /** Rule 8. What was signed is these files and no others. */
  async #isIntact(s: Server): Promise<boolean> {
    if (s.spoiled === true) return false;
    const isSame = await this.#p.copies.check(s.server, s.digest, s.definition);
    if (!isSame) this.spoiled(s);
    return isSame;
  }
  spoiled(s: Server): void {
    this.#p.store().tx((t) => {
      const now = serverById(t, s.id);
      if (now === null || now.spoiled === true) return;
      changeServer(t, this.#p.clock, s.id, { spoiled: true });
      const text = `The files of "${called(s)}" on this Mac are not those that you signed, so it is off. Remove it and add it again.`;
      tellOwner(t, this.#p.clock, s, 'connector_files_changed', text);
      this.#audit(t, s.server, 'files_changed');
    });
    this.#begin(() => this.stop(s.server, 'files_changed'));
  }
  stoppedByItself(server: string, why: 'failed_starts' | 'bad_protocol'): void {
    this.#p.store().tx((t) => {
      const s = findServer(t, server);
      if (s === null) return;
      const what =
        why === 'failed_starts' ? 'did not start three times' : 'answered in a way that cannot be read';
      const text = `"${called(s)}" ${what}, so Xinu Bot lets it rest for ten minutes.`;
      tellOwner(t, this.#p.clock, s, 'connector_stopped', text);
      this.#audit(t, server, 'rests', { why });
    });
  }
  /** Only the owner lets it go on. Its last sheet stays, and stands still now. */
  restless(t: Tx, s: Server): void {
    this.#p.connections().pause(t, s.id);
    const text = `"${called(s)}" changed its tools three times within an hour, so Xinu Bot has paused it. You can let it go on under Connections.`;
    tellOwner(t, this.#p.clock, s, 'connector_restless', text);
    this.#audit(t, s.server, 'restless');
  }
  changed(server: string): void {
    this.#p.lists.flag(server);
  }
  /** One that came with a plug-in asked for this place. The page of the plug-in shows it. */
  refused(server: string, host: string): void {
    this.#p.store().tx((t) => {
      const s = findServer(t, server);
      const { refused = [] } = s ?? {};
      if (s === null || refused.includes(host) || refused.length >= MOST_REFUSED) return;
      changeServer(t, this.#p.clock, s.id, { refused: [...refused, t.clean(host, null)] });
    });
  }
  noted(server: string, what: string, details: Record<string, string> = {}): void {
    this.#p.store().tx((t) => this.#audit(t, server, what, details));
  }
  #audit(t: Tx, server: string, what: string, more: JsonObject = {}): void {
    this.#p.audit().append(t, { kind: 'extension', body: { server, what, ...more } });
  }

  #begin(fn: () => Promise<void>): void {
    if (this.#end.signal.aborted) return;
    const work = Promise.try(fn)
      .catch((e: unknown) => {
        if (!this.#end.signal.aborted) this.#p.log().error('mcp.work', e);
      })
      .finally(() => this.#work.delete(work));
    this.#work.add(work);
  }
  /** Until everything that a change has begun is over. */
  async idle(): Promise<void> {
    while (this.#work.size > 0) await Promise.all(this.#work);
  }
  async close(): Promise<void> {
    this.#end.abort();
    for (const timer of this.#hours.values()) timer.cancel();
    this.#hours.clear();
    await this.#p.locals.close();
    await this.idle();
  }
}
const isAtWork = (s: Server): boolean => hasWorked(s) && s.account.state === 'ok' && !s.account.paused;
const isReady = (s: Server): boolean =>
  s.signIn === undefined && (s.asks ?? []).every(isOfAddress) && !hasWorked(s);
/** Signed in beside another account of the same server: nobody has asked it for its tools yet. */
const isUnread = (s: Server): boolean => isAtWork(s) && s.tools === undefined;
/** What it gets of the owner, without the numbers of projects that stand in its address. */
const keysOf = ({ asks = [] }: Server): string[] =>
  asks.filter((name) => !(isOfAddress(name) && isIdOnly(name.slice(4))));
/** Many services answer so to a key that they do not know. */
const isForbidden = (e: unknown): boolean => e instanceof XinuError && e.details?.['status'] === 403;
const isStopped = (e: XinuError): boolean => e.details?.['reason'] === STOPPED.reason;
const cut = (text: string): string => {
  const line = text.slice(0, MAX_DESCRIPTION).replaceAll(/\s+/g, ' ').trim();
  return line.length > WORDS ? `${line.slice(0, WORDS - 1).trimEnd()}…` : line;
};
