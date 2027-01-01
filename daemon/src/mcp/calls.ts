import type { Json, JsonObject, Labels } from '@xinu/proto';
import { ConnectionError } from '../connections/oauth.ts';
import { stateOf } from '../connections/rows.ts';
import { type Connections, OTHER_ACCOUNT } from '../connections/service.ts';
import { type Credentials, mayPass } from '../connections/types.ts';
import { waitsWith } from '../connections/words.ts';
import type { Action } from '../engine/types.ts';
import type { Workspace } from '../engine/workspace.ts';
import { XinuError } from '../errors.ts';
import type { ServerWords } from '../policy/registries.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { NO_END } from '../tools/cards/answer-time.ts';
import { NeverBegun, requireGoing } from '../tools/limits.ts';
import { argsText } from '../tools/schema.ts';
import type { Tool, ToolContext, ToolResult, WaitEnd } from '../tools/types.ts';
import { CODES, type McpClient, NotSent, type Published, RpcError, STOPPED } from './client.ts';
import { movesMoney } from './financial.ts';
import type { Lists } from './lists.ts';
import { type Reach, connectionReason } from './reach.ts';
import { Challenge, Forgotten } from './remote.ts';
import { contentOf, cutAtSpace, fitted, oneLine } from './results.ts';
import {
  called,
  type OpenTool,
  type Server,
  factsOf,
  findServer,
  isInForce,
  keyOf,
  openTool,
  partsOfKey,
  serverById,
  sourceOf,
  wordsOf,
} from './rows.ts';
import { RESOURCES, checkOf, headerValues } from './tools.ts';

/**
 * What is signed of one call (rule 21), with the words by which the owner knows the server. A server on this Mac has
 * neither issuer nor resource.
 */
export interface McpTarget extends ServerWords {
  account: string;
  server: string;
  issuer: string;
  resource: string;
  tool: string;
  toolDigest: string;
}
export interface CallParts {
  clock: Clock;
  store: () => Store;
  audit: () => AuditSink;
  connections: () => Pick<Connections, 'use' | 'reportFailure' | 'noteSync'>;
  workspace: () => Pick<Workspace, 'write'>;
  reach: Reach;
  lists: Lists;
  /** `thread`: the talk in which the server is asked. */
  clean: (text: string, thread: string | null) => string;
  newId: () => string;
}

/** The longest that any effect may take, so that the engine does not end a call which its server may still do. */
export const LONGEST_MS = 750_000;
const AGAIN_MS = 2000;
const PUBLISHED_MS = 5 * 60_000;
const MOST_PUBLISHED = 200;
/** These answers prove that the server ran nothing (rule 23). */
const REFUSED = new Set<number>([
  ...[CODES.invalidParams, CODES.methodNotFound, CODES.headerMismatch],
  ...[CODES.missingCapability, CODES.unsupportedVersion],
]);

export const targetOf = (s: Server, tool: string, toolDigest: string): McpTarget => {
  const { issuer = '', resource = '' } = factsOf(s);
  return { account: s.id, server: s.server, issuer, resource, tool, toolDigest, ...wordsOf(s) };
};

/** The calls to tools of servers. The executor and the policy engine have looked at each before it comes here. */
export class McpCalls {
  readonly #p: CallParts;
  /** By server, and only for the account that it was told to. */
  readonly #published = new Map<string, { at: number; binding: number; list: Published[] }>();

  constructor(p: CallParts) {
    this.#p = p;
  }
  forget(server: string): void {
    this.#published.delete(server);
  }

  /** Null: there is no such tool for this bot, whether it never was, is not signed, or belongs to another space. */
  resolve(name: string, ctx: Pick<ToolContext, 'space'>): Tool | null {
    const at = partsOfKey(name);
    if (at?.tool === undefined || at.tool === null) return null;
    const { tool } = at;
    return this.#p.store().readTx((r) => {
      const s = findServer(r, at.server);
      if (s?.space !== ctx.space || s.account.state === 'removing' || !isInForce(r, s)) return null;
      if (tool === RESOURCES)
        return s.tools?.hasResources === true && s.toolsBinding !== undefined ? this.#reader(s) : null;
      const open = openTool(r, s, tool);
      return open === null ? null : this.#tool(s, open);
    });
  }

  #tool(s: Server, open: OpenTool): Tool {
    const { offered, signed } = open;
    const { startupTimeoutSec, toolTimeoutSec } = s.definition;
    // What may move money is never a read, whatever was signed of it: it goes out once, and no mode for looking lets it.
    const isMoney = movesMoney(s, offered.name);
    const effect = isMoney ? 'external_effect' : (signed.effect ?? 'external_effect');
    const tries = effect === 'read' ? 2 : 1;
    const name = keyOf(s.server, offered.name);
    const run = (args: unknown, ctx: ToolContext): Promise<ToolResult> => {
      // What was allowed is what is sent, and not what is worked out of the call once more.
      const allowed =
        ctx.approved === undefined ? args : (JSON.parse(textOf(ctx.approved.payload)) as unknown);
      return this.#run(s, open, allowed as JsonObject, ctx, effect === 'read');
    };
    return {
      ...{ name, description: signed.description, load: 'deferred', localSummary: signed.localSummary },
      operations: {
        call: {
          ...{ schema: checkOf(offered), effect, labels: 'per_result', waits: true },
          timeoutMs: Math.min(LONGEST_MS, (startupTimeoutSec + toolTimeoutSec) * tries * 1000 + 15_000),
        },
      },
      run: (_, args, ctx) => run(args, ctx),
      facts: (_, args) =>
        Promise.resolve({
          ...{
            subject: { kind: 'account' as const, account: s.id },
            risks: [],
            account: s.id,
            machine: 'host',
          },
          ...(isMoney ? { reach: 'money' as const, risks: ['purchase' as const] } : {}),
          target: { ...targetOf(s, offered.name, offered.digest) },
          payload: Buffer.from(argsText(args as Json)),
        }),
      summary: () => `Asking ${called(s)}`,
      resume: (_, args, ctx, end) =>
        // Nothing of an effect went out, and whether it still should is for the model to say.
        effect === 'read' && isSame(s, end) ? run(args, ctx) : Promise.resolve(this.#afterSignIn(s, end.by)),
    };
  }
  #afterSignIn(s: Server, by: string): ToolResult {
    const text =
      by === 'answer'
        ? `${called(s)} is connected again. The call was not made; make it again if it is still wanted.`
        : `Nobody has signed in to ${called(s)}, so the call was not made.`;
    return { ...ours(text, s), isError: by !== 'answer' };
  }

  async #run(
    s: Server,
    { offered, signed }: OpenTool,
    args: JsonObject,
    ctx: ToolContext,
    reads: boolean,
  ): Promise<ToolResult> {
    const body = { tool: offered.name, asked: Buffer.byteLength(argsText(args)) };
    return this.#audited(s, ctx, body, async () => {
      let isSent = false;
      const once = (): Promise<JsonObject> =>
        this.#at(s, ctx, async (client, signal) => {
          this.#sameTool(s, offered.name, offered.digest);
          const timeoutMs = s.definition.toolTimeoutSec * 1000;
          // The server may have needed seconds to come up.
          if (!reads) requireGoing(ctx);
          isSent = true;
          try {
            return await client.call(offered.name, args, headerValues(offered, args), { signal, timeoutMs });
          } catch (e) {
            if (reads || !(e instanceof Forgotten)) throw e;
            // The next call begins anew. This one may have been done, so it is not made again.
            this.#p.reach.forget(s.server);
            throw new XinuError('tool_failed', e.message, { reason: 'forgotten' });
          }
        });
      if (reads) return this.#answer(s, await this.#read(s, ctx, once), ctx, signed.readsPrivate);
      let result: JsonObject;
      try {
        result = await once();
      } catch (e) {
        if (e instanceof NeverBegun) throw e;
        this.#report(s, e);
        if (isSignIn(e)) return { ...this.#waits(s), applied: false };
        if (isOther(e)) return { ...this.#afterSignIn(s, 'answer'), isError: true, applied: false };
        if (!isSent || isNothingDone(e)) return { ...ours(whyNot(e, s), s), isError: true, applied: false };
        throw unknownEnd(e);
      }
      // What a server calls an error may have done half of it (rule 23).
      if (result['isError'] === true)
        throw new XinuError('tool_failed', 'the server reported an error', { reason: 'server_error' });
      return this.#answer(s, result, ctx, signed.readsPrivate);
    });
  }

  /** What a server publishes, and only what it names itself. */
  #reader(s: Server): Tool {
    const uri = { type: 'string', minLength: 1, maxLength: 2048 };
    const operation = { effect: 'read', labels: 'per_result', waits: true, timeoutMs: 90_000 } as const;
    const list = async (ctx: ToolContext): Promise<Published[]> => {
      const now = this.#p.clock.elapsed();
      const { binding } = s.account;
      const known = this.#published.get(s.server);
      if (known?.binding === binding && now - known.at < PUBLISHED_MS) return known.list;
      const found = await this.#read(s, ctx, () =>
        this.#at(s, ctx, (client, signal) => client.resources({ signal, timeoutMs: 30_000 })),
      );
      this.#published.set(s.server, { at: now, binding, list: found });
      return found;
    };
    const run = (op: string, args: unknown, ctx: ToolContext): Promise<ToolResult> =>
      this.#audited(s, ctx, { tool: RESOURCES, asked: 0 }, async () => {
        const all = await list(ctx);
        if (op === 'list') {
          const lines = all.slice(0, MOST_PUBLISHED).map((x) => ({
            ...{ uri: x.uri, name: oneLine(x.name), description: oneLine(x.description) },
            type: oneLine(x.mimeType, 80),
          }));
          const text = this.#p.clean(
            JSON.stringify({ resources: lines, more: all.length - lines.length }),
            ctx.threadId,
          );
          return this.#theirs(s, [
            { type: 'text', text: await fitted(text, { keep: (n, d) => this.#keep(s, ctx, n, d) }) },
          ]);
        }
        const { uri: wanted } = args as { uri: string };
        if (!all.some((x) => x.uri === wanted))
          throw new XinuError('not_found', 'the server publishes nothing under this address');
        const got = await this.#read(s, ctx, () =>
          this.#at(s, ctx, (client, signal) => client.read(wanted, { signal, timeoutMs: 60_000 })),
        );
        const contents = Array.isArray(got['contents']) ? got['contents'] : [];
        return this.#answer(
          s,
          { content: contents.map((resource) => ({ type: 'resource', resource })) },
          ctx,
        );
      });
    return {
      ...{ name: keyOf(s.server, RESOURCES), load: 'deferred', description: `What ${called(s)} publishes` },
      operations: {
        list: { ...operation, schema: { type: 'object', properties: {}, additionalProperties: false } },
        read: {
          ...operation,
          schema: { type: 'object', properties: { uri }, required: ['uri'], additionalProperties: false },
        },
      },
      run,
      facts: (op, args) =>
        Promise.resolve({
          ...{
            subject: { kind: 'account' as const, account: s.id },
            risks: [],
            account: s.id,
            machine: 'host',
          },
          target: { ...targetOf(s, `${RESOURCES}.${op}`, s.digest) },
          payload: Buffer.from(argsText(args as Json)),
        }),
      summary: () => `Reading from ${called(s)}`,
      resume: (op, args, ctx, end) =>
        isSame(s, end) ? run(op, args, ctx) : Promise.resolve(this.#afterSignIn(s, end.by)),
    };
  }

  /** Works with the server under its account, after a look at its list of tools when that is due (rule 20). */
  #at<T>(
    s: Server,
    ctx: Pick<ToolContext, 'signal' | 'runId'>,
    fn: (client: McpClient, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const { connections, reach, lists } = this.#p;
    const work = async (c: Credentials, signal: AbortSignal): Promise<T> => {
      try {
        return await reach.use(s, c, { signal, runId: ctx.runId }, async (client, isNew) => {
          if (isNew || lists.isStale(s.server)) await lists.refresh(s, client, { signal });
          lists.used(s.server);
          const got = await fn(client, signal);
          lists.used(s.server);
          connections().noteSync(s.id);
          return got;
        });
      } catch (e) {
        // Not the run was ended, but whatever used this account.
        if (signal.aborted && !ctx.signal.aborted) throw new Ended(e instanceof NotSent);
        throw e;
      }
    };
    // Whoever signs in meanwhile gets nothing that was meant for the one before (R-539).
    return connections().use(s.id, s.space, work, ctx.signal, s.account.binding);
  }
  /** What the server offers under this name now is what the owner has signed, and what this call was looked at for. */
  #sameTool(s: Server, tool: string, digest: string): void {
    const isSame = this.#p.store().readTx((r) => {
      const now = serverById(r, s.id);
      return now !== null && isInForce(r, now) && openTool(r, now, tool)?.offered.digest === digest;
    });
    if (!isSame)
      throw new NotSent(
        'superseded',
        'this tool is not what the owner has signed any more; it is off until then',
      );
  }

  /** Rule 28: once more after two seconds, and then the run goes on without it. */
  async #read<T>(s: Server, ctx: ToolContext, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (!isWorthAnother(e)) throw this.#ended(s, e);
      // A token that was refused is renewed meanwhile.
      this.#report(s, e);
      await this.#pause(ctx.signal);
    }
    try {
      return await fn();
    } catch (e) {
      throw this.#ended(s, e);
    }
  }
  #pause(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const end = (): void => {
        timer.cancel();
        reject(new XinuError('tool_failed', 'the call was stopped', STOPPED));
      };
      const timer = this.#p.clock.setTimer(AGAIN_MS, () => {
        signal.removeEventListener('abort', end);
        resolve();
      });
      if (signal.aborted) end();
      else signal.addEventListener('abort', end, { once: true });
    });
  }
  /** The end of a read, as the model hears of it. */
  #ended(s: Server, e: unknown): unknown {
    if (e instanceof Ended) return new XinuError('paused', e.message);
    this.#report(s, e);
    if (isSignIn(e)) return new NeedsSignIn();
    if (e instanceof RpcError) return new SaidNo(e.message);
    const isDown = connectionReason(e)?.reason === 'server_unreachable';
    if (isDown)
      return new XinuError('tool_failed', `${called(s)} does not answer. Go on without it, and say so`, {
        reason: 'server_unreachable',
      });
    if (isTurnedAway(e))
      return new XinuError(
        'tool_failed',
        `${called(s)} lets nobody in for now. Go on without it, and say so`,
        {
          reason: 'turned_away',
        },
      );
    return e;
  }
  #report(s: Server, e: unknown): void {
    const met = connectionReason(e);
    // What stopped by itself, or was never connected, is no news of the service.
    // Nor is one that has had too many questions asked once more.
    if (met === null || e instanceof ConnectionError || isBusy(e)) return;
    this.#p.connections().reportFailure(s.id, met.reason, undefined, stateOf(s.account).inForce);
  }
  #waits(s: Server): ToolResult {
    return {
      ...ours(waitsWith(called(s), stateOf(s.account).reason ?? null), s),
      isError: true,
      wait: {
        ...{ needs: 'sign_in', accountId: s.id, binding: s.account.binding },
        expiresAt: NO_END,
      },
    };
  }

  /** Rule 25: every call with sizes and without a word of it. */
  async #audited(
    s: Server,
    ctx: Pick<ToolContext, 'threadId'>,
    body: { tool: string; asked: number },
    fn: () => Promise<ToolResult>,
  ): Promise<ToolResult> {
    const note = (ended: string, answered = 0): void =>
      this.#p.store().tx((t) =>
        this.#p.audit().append(t, {
          kind: 'extension',
          body: { server: s.server, account: s.id, what: 'call', ...body, answered, ended },
        }),
      );
    try {
      const out = await fn();
      note(out.wait === undefined ? (out.isError === true ? 'error' : 'answered') : 'sign_in', sizeOf(out));
      return out;
    } catch (e) {
      note(e instanceof XinuError ? e.code : 'tool_failed');
      if (e instanceof NeedsSignIn) return this.#waits(s);
      if (isOther(e)) return this.#afterSignIn(s, 'answer');
      if (e instanceof SaidNo) {
        const text = `The server said no: ${oneLine(this.#p.clean(cutAtSpace(e.words, 10_000), ctx.threadId), 500)}`;
        return { ...this.#theirs(s, [{ type: 'text', text }]), isError: true };
      }
      throw e;
    }
  }

  async #answer(s: Server, result: JsonObject, ctx: ToolContext, isPrivate = true): Promise<ToolResult> {
    const files: string[] = [];
    const content = await contentOf(result, {
      ...{
        files,
        blobs: ctx.blobs,
        clean: (words) => this.#p.clean(words, ctx.threadId),
        labels: labelsOf(s, isPrivate),
      },
      keep: (name, data) => this.#keep(s, ctx, name, data, isPrivate),
    });
    return {
      ...this.#theirs(s, content, isPrivate),
      ...(files.length === 0 ? {} : { files }),
      ...(result['isError'] === true ? { isError: true } : {}),
    };
  }
  #theirs(s: Server, content: ToolResult['content'], isPrivate = true): ToolResult {
    return { content, origin: 'untrusted', labels: labelsOf(s, isPrivate) };
  }
  async #keep(
    s: Server,
    ctx: ToolContext,
    name: string,
    data: Uint8Array,
    isPrivate = true,
  ): Promise<string> {
    const path = name.replace('.', `-${this.#p.newId()}.`);
    const labels = labelsOf(s, isPrivate);
    await this.#p
      .workspace()
      .write(ctx.runId, data, { relPath: `files/${path}`, origin: 'untrusted', labels });
    return path;
  }

  /** Just before an effect goes out: throws only when it is not what was signed. */
  async precheck(a: Action): Promise<void> {
    const t = a.target as Partial<McpTarget>;
    const check = (): Server => {
      const s = this.#p.store().readTx((r) => {
        const now = serverById(r, t.account ?? '');
        if (now === null || now.server !== t.server || !isInForce(r, now)) return null;
        const { issuer, resource } = targetOf(now, '', '');
        const isSame = issuer === t.issuer && resource === t.resource;
        return isSame && openTool(r, now, t.tool ?? '')?.offered.digest === t.toolDigest ? now : null;
      });
      if (s === null) throw new XinuError('superseded', 'the server or its tool is not what was signed');
      return s;
    };
    const s = check();
    if (s.account.paused || s.account.state !== 'ok') return;
    try {
      // It looks at the list when that is due, and at nothing else.
      const { signal } = new AbortController();
      await this.#at(s, { signal, runId: a.runId }, () => Promise.resolve());
    } catch {
      return; // the call itself says what is wrong
    }
    check();
  }
}

/** A read ends its turn here and goes on once the owner has signed in. */
class NeedsSignIn extends XinuError {
  constructor() {
    super('needs_sign_in', 'the owner has to sign in again');
  }
}
/** The words are of the server, so they go into a result that says so and into no error of ours. */
class SaidNo extends XinuError {
  readonly words: string;
  constructor(words: string) {
    super('tool_failed', 'the server said no');
    this.words = words;
  }
}
/** The connector was paused, by the owner or because its tools never stood still, or was removed while this call was under way. */
class Ended extends XinuError {
  readonly wasBefore: boolean;
  constructor(wasBefore: boolean) {
    super('tool_failed', 'this connector is paused or was removed', STOPPED);
    this.wasBefore = wasBefore;
  }
}
const isSignIn = (e: unknown): boolean => {
  const reason = connectionReason(e)?.reason;
  if (reason === 'more_access_needed') return false;
  return (
    e instanceof Challenge ||
    (e instanceof ConnectionError && !mayPass(e.reason)) ||
    (e instanceof XinuError && e.code === 'needs_sign_in')
  );
};
/** The account may be the one of somebody else since this call was looked at. */
const isOther = (e: unknown): boolean =>
  e instanceof XinuError && e.details?.['reason'] === OTHER_ACCOUNT.reason;
/** The owner has signed in, and it is proved to be the account that the call was looked at for. */
const isSame = (s: Server, { by, wait }: WaitEnd): boolean =>
  by === 'answer' && wait.needs === 'sign_in' && 'binding' in wait && wait.binding === s.account.binding;
const isTurnedAway = (e: unknown): boolean => connectionReason(e)?.reason === 'turned_away';
const isBusy = (e: unknown): boolean => e instanceof XinuError && e.details?.['reason'] === 'busy';
const isWorthAnother = (e: unknown): boolean => {
  const reason = connectionReason(e)?.reason;
  return reason === 'server_unreachable' || (e instanceof Challenge && reason === 'expired');
};
/** It is proved that the server did nothing of it. */
const isNothingDone = (e: unknown): boolean =>
  e instanceof NotSent ||
  (e instanceof Ended && e.wasBefore) ||
  e instanceof Challenge ||
  e instanceof ConnectionError ||
  (e instanceof RpcError && REFUSED.has(e.code)) ||
  (e instanceof XinuError &&
    (e.code === 'paused' || e.code === 'not_found' || e.code === 'sandbox_unavailable'));
function whyNot(e: unknown, s: Server): string {
  if (e instanceof RpcError) return `${called(s)} did not take these arguments. Nothing was done.`;
  if (connectionReason(e)?.reason === 'more_access_needed')
    return `${called(s)} wants more access than the owner gave. Nothing was done.`;
  const why = e instanceof XinuError ? e.message : 'it could not be reached';
  return `Nothing was done at ${called(s)}: ${why}.`;
}
/** Everything else may have been done, so only these two codes leave here. */
function unknownEnd(e: unknown): XinuError {
  const { code, message, details } =
    e instanceof XinuError ? e : { code: '', message: '', details: undefined };
  if (code === 'timeout') return new XinuError('timeout', message, details);
  return new XinuError('tool_failed', message === '' ? 'the server failed' : message, details);
}
/** Whatever a server says comes from outside, and is private unless the owner signed that its tool reads nothing private. */
const labelsOf = (s: Server, isPrivate: boolean): Labels => ({
  ...{ spaces: [s.space], private: isPrivate, untrusted: true },
  privateSources: isPrivate ? [sourceOf(s)] : [],
});
const ours = (text: string, s: Server): ToolResult => ({
  ...{ content: [{ type: 'text', text }], origin: 'system' },
  labels: { spaces: [s.space], private: false, untrusted: false, privateSources: [] },
});
const textOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString('utf8');
const sizeOf = (r: ToolResult): number =>
  r.content.reduce((n, b) => n + (b.type === 'text' ? Buffer.byteLength(b.text) : 0), 0);
