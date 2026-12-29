import { mkdir, realpath, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { JOB_LIMITS, type SandboxRunner, type ServerChild } from '../tools/shell/runner.ts';
import type { ServersThere } from '../desk/work-servers.ts';
import type { FolderHold } from '../tools/paths/folders.ts';
import type { EgressProxy } from '../web/egress/proxy.ts';
import { McpClient, NotSent, STOPPED } from './client.ts';
import type { LocalServer } from './config.ts';
import { hostsThere, needsNode, startThere, surroundings } from './guest-start.ts';
import { type LaunchParts, prepare } from './launch.ts';
import { OwnKey } from './own-key.ts';
import { StdioLine } from './stdio.ts';

/** Rule 13. */
export const MOST_AT_ONCE = 4;
export const IDLE_MS = 5 * 60_000;
const WAIT_MS = 30_000;
const MOST_FAILURES = 3;
const FAILURES_MS = 10 * 60_000;

/** What one start needs to know. It is asked anew for each, so that nothing outlives a change. */
export interface LocalSpec extends Pick<
  LaunchParts,
  'copy' | 'secrets' | 'readRoots' | 'writeRoots' | 'owner'
> {
  space: string;
  runId?: string;
  /** Its connection. */
  account: string;
  definition: LocalServer;
  /** The folders of the owner that it gets, from now on. It ends when it loses one. */
  hold: () => FolderHold;
}
export interface LocalParts {
  clock: Clock;
  log: Logger;
  sandbox: () => SandboxRunner | null;
  /** Until the part of the program that brings the sandbox works or is off: at a start it comes after this one. */
  ready: () => Promise<unknown>;
  proxy: () => EgressProxy;
  /** Runs what came with a plug-in, in the bot's own Mac. Null: that part is not there or not open. */
  there: () => ServersThere | null;
  /** It asked for a place on the web that the owner has not signed. */
  onRefused: (server: string, host: string) => void;
  /** `workspaces/.connectors/jobs`, where the look for leftovers of a crash clears up too. */
  jobs: string;
  node: string | null;
  developer: string | null;
  /** The server says that its tools are not what they were. */
  onChanged: (server: string) => void;
  /** It is not started again for a while: it failed too often, or spoke nonsense. */
  onStopped: (server: string, why: 'failed_starts' | 'bad_protocol') => void;
  audit: (server: string, what: 'start' | 'stop', details?: Record<string, string>) => void;
}

/** For whom a program runs. It has got its key at its start and keeps it, so another key needs another start. */
export interface Whose {
  /** Of the account. A higher one is of whoever came later. */
  binding: number;
  /** The same text for the same secrets. It is asked again after each wait, and throws once they are of nobody here. */
  key: () => string;
  /** The key is being tried and is not in force yet. */
  isTried?: boolean;
}
/** The one program of a server, from its start on. */
interface Held {
  key: string;
  binding: number;
  isTried: boolean;
  up: Promise<Running>;
  /** What is being asked of it. */
  works: Set<Promise<void>>;
}
interface Running {
  held: Held;
  client: McpClient;
  line: StdioLine;
  child: ServerChild;
  uses: number;
  idle: { cancel(): void } | null;
  /** On `clock.elapsed()`. */
  usedAt: number;
  end: AbortController;
  /** Its processes are gone and its folder is deleted. */
  gone: Promise<void>;
}

/** The servers that run on this Mac: started at the first use, a few at a time, and gone when nobody needs them. */
export class LocalServers {
  readonly #p: LocalParts;
  readonly #running = new Map<string, Held>();
  /** Everything that has a place, up or on its way up or down. */
  #places = 0;
  readonly #waiting = new Set<() => void>();
  readonly #failures = new Map<string, number[]>();
  readonly #up = new Map<string, Running>();
  readonly #starting = new Map<string, AbortController>();
  /** On their way down, each until nothing of it is left. */
  readonly #leaving = new Map<Running, string>();
  readonly #stopping = new Map<string, Promise<void>>();
  readonly #replacements = new Map<AbortController, string>();
  #isClosed = false;

  constructor(p: LocalParts) {
    this.#p = p;
  }

  /** The names of those that run. */
  running(): string[] {
    return [...this.#up.keys()];
  }

  /**
   * Works with the server, which is started if need be. `isNew` is true for whoever started it. There is one program for
   * a server at a time, and it is only used by those whose key it has.
   */
  async use<T>(
    server: string,
    spec: () => Promise<LocalSpec>,
    signal: AbortSignal,
    fn: (c: McpClient, isNew: boolean) => Promise<T>,
    whose: Whose = { binding: 0, key: () => '' },
  ): Promise<T> {
    const work = Promise.withResolvers<void>();
    const { held, isNew } = await this.#held(server, spec, signal, whose, work.promise);
    try {
      return await this.#work(server, await untilAborted(held.up, signal), (c) => fn(c, isNew));
    } catch (e) {
      // A key that was refused gets no more work, and whoever waits goes on with the one in force.
      if (held.isTried && this.#running.get(server) === held) await this.stop(server, 'other_key');
      throw e;
    } finally {
      held.works.delete(work.promise);
      work.resolve();
    }
  }
  async #work<T>(server: string, r: Running, fn: (c: McpClient) => Promise<T>): Promise<T> {
    r.idle?.cancel();
    r.idle = null;
    r.uses += 1;
    try {
      return await fn(r.client);
    } finally {
      r.uses -= 1;
      r.usedAt = this.#p.clock.elapsed();
      if (r.uses === 0) {
        // One that ended meanwhile rests no more, and by now its name may be that of another program.
        if (this.#up.get(server) === r) this.#rest(server, r);
        this.#makeRoom();
      }
    }
  }
  /** It ends after five minutes unless somebody works with it. */
  #rest(server: string, r: Running): void {
    r.idle = this.#p.clock.setTimer(IDLE_MS, () => void this.stop(server, 'idle'));
  }
  /** The program that has this key. One with another key ends first. */
  async #held(
    server: string,
    spec: () => Promise<LocalSpec>,
    signal: AbortSignal,
    { binding, key: keyNow, isTried = false }: Whose,
    work: Promise<void>,
  ): Promise<{ held: Held; isNew: boolean }> {
    for (;;) {
      const stopping = this.#stopping.get(server);
      const leaving = this.#exits(server);
      if (stopping !== undefined || leaving.length > 0) {
        await this.#waitForExit(server, stopping ?? Promise.all(leaving), signal);
        continue;
      }
      const key = keyNow();
      const known = this.#running.get(server);
      if (known?.key === key) {
        known.binding = Math.max(known.binding, binding);
        known.isTried &&= isTried;
        known.works.add(work);
        return { held: known, isNew: false };
      }
      // A key that is tried or came later ends the work with the one before. The other way round the work ends first.
      const mayBegin = known === undefined || isTried || binding > known.binding || known.works.size === 0;
      if (!mayBegin) {
        await untilAborted(Promise.all(known.works), signal);
        continue;
      }
      if (known !== undefined) {
        await this.#waitForExit(server, this.stop(server, 'other_key'), signal);
        continue;
      }
      // It has the place from now on, so that nobody starts another one meanwhile.
      const up = Promise.withResolvers<Running>();
      const held: Held = { ...{ key, binding, isTried, up: up.promise }, works: new Set([work]) };
      this.#running.set(server, held);
      up.resolve(this.#start(server, spec, held));
      up.promise.catch(() => this.#drop(server, held));
      return { held, isNew: true };
    }
  }
  #drop(server: string, held: Held): void {
    if (this.#running.get(server) === held) this.#running.delete(server);
  }

  #exits(server: string): Promise<void>[] {
    return [...this.#leaving].filter(([, of]) => of === server).map(([x]) => x.gone);
  }
  /** Only this caller times out. The server keeps its place until its end is confirmed. */
  async #waitForExit(server: string, end: Promise<unknown>, signal: AbortSignal): Promise<void> {
    // A second Stop also cancels anyone who asked to start between the two stops.
    const waiting = new AbortController();
    this.#replacements.set(waiting, server);
    try {
      const exit = untilAborted(end, AbortSignal.any([signal, waiting.signal]));
      await withDeadline(
        this.#p.clock,
        WAIT_MS,
        exit,
        () => new NotSent('lease_limit', 'The previous server is still stopping. Try again in a moment.'),
      );
    } finally {
      this.#replacements.delete(waiting);
      waiting.abort();
    }
  }

  async #start(server: string, spec: () => Promise<LocalSpec>, held: Held): Promise<Running> {
    const end = new AbortController();
    this.#starting.set(server, end);
    try {
      return await this.#launch(server, spec, held, end);
    } finally {
      if (this.#starting.get(server) === end) this.#starting.delete(server);
    }
  }
  async #launch(
    server: string,
    spec: () => Promise<LocalSpec>,
    held: Held,
    end: AbortController,
  ): Promise<Running> {
    const { clock, log } = this.#p;
    this.#checkFailures(server);
    await this.#place(end.signal);
    let hasPlace = true;
    const leave = (): void => {
      if (!hasPlace) return;
      hasPlace = false;
      this.#places -= 1;
      this.#next();
    };
    let folder = join(this.#p.jobs, `${server}-${randomUUID()}`);
    let credential: string | null = null;
    let child: ServerChild | null = null;
    let folders: FolderHold | null = null;
    let cleared: Promise<void> | null = null;
    const clear = (): Promise<void> => (cleared ??= clearOnce());
    const clearOnce = async (): Promise<void> => {
      folders?.release();
      if (credential !== null) this.#p.proxy().revoke(credential);
      credential = null;
      const sandbox = this.#p.sandbox();
      // The note in the folder is how a later look finds what could not be ended. It then takes the folder away.
      if (sandbox?.isAlive(folder) === true) sandbox.leave(folder);
      else
        await rm(folder, { recursive: true, force: true }).catch((e: unknown) => log.error('mcp.clear', e));
      leave();
    };
    try {
      const s = await spec();
      folders = s.hold();
      folders.signal.addEventListener('abort', () => void this.stop(server, 'folder_closed'), { once: true });
      const { startupTimeoutSec, plugIn } = s.definition;
      const here = async (): Promise<ServerChild> => {
        await untilAborted(this.#p.ready(), end.signal);
        const sandbox = this.#p.sandbox();
        if (sandbox === null || !(await sandbox.available()))
          throw new NotSent('sandbox_unavailable', 'there is no sandbox on this Mac to run the server in');
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const { node, developer } = this.#p;
        // The rules of the sandbox know a file by its real path alone, and the data folder can lie behind a link.
        folder = await realpath(folder);
        const owner = { ...s.owner, data: await realpath(s.owner.data).catch(() => s.owner.data) };
        const launch = prepare({ ...s, copy: await realpath(s.copy), owner, folder, node, developer });
        const { networkHosts } = s.definition;
        const proxy =
          networkHosts.length === 0
            ? undefined
            : await this.#p.proxy().issue({ client: 'child', space: s.space, allowedHosts: networkHosts });
        credential = proxy?.id ?? null;
        return sandbox.serve(
          {
            ...{ ...launch, folder, limits: { ...JOB_LIMITS, timeoutMs: Infinity } },
            ...(proxy === undefined ? {} : { proxy }),
          },
          end.signal,
        );
      };
      // What came with a plug-in never runs on this Mac, whatever becomes of the other one.
      child = await (plugIn === undefined ? here() : this.#there(server, s, held.isTried, end.signal));
      const line = new StdioLine(child, clock, new OwnKey(s.secrets));
      line.onNotice = (method) => {
        if (method === 'notifications/tools/list_changed') this.#p.onChanged(server);
      };
      const client = new McpClient(line);
      await client.connect({ signal: end.signal, timeoutMs: startupTimeoutSec * 1000 });
      const { exited } = child;
      const running: Running = {
        ...{ held, client, line, child, uses: 0, idle: null, usedAt: clock.elapsed(), end },
        gone: exited.catch(() => undefined).then(clear),
      };
      this.#up.set(server, running);
      // Whoever started it may have gone meanwhile, and then nobody else would end it.
      this.#rest(server, running);
      this.#p.audit(server, 'start');
      void line.over.then((why) => {
        this.#gone(server, running);
        if (why !== null) this.#stopForNow(server, 'bad_protocol');
      });
      void client.listen({ signal: end.signal }).catch(() => undefined);
      this.#failures.delete(server);
      return running;
    } catch (e) {
      await child?.kill();
      await clear();
      if (end.signal.aborted) throw new NotSent('tool_failed', 'the server was stopped', STOPPED);
      // What this Mac or the owner has to change is no failure of the server.
      const own = e instanceof XinuError && (e instanceof NotThere || OURS.has(e.code));
      if (!own) this.#failed(server);
      if (own) throw e instanceof NotSent ? e : new NotSent(e.code, e.message, e.details);
      log.error('mcp.start', e, { server });
      throw new NotSent('tool_failed', 'the server did not start', { reason: 'server_unreachable' });
    }
  }

  async #there(server: string, s: LocalSpec, isNew: boolean, signal: AbortSignal): Promise<ServerChild> {
    const there = this.#p.there();
    if (there === null)
      throw new NotSent('unsupported', "this runs only in the bot's own Mac, which is not there", {
        reason: 'not_supported',
      });
    const { definition: d, account, space, copy, secrets } = s;
    const ask = {
      ...{ account, space, copy, isNew, hosts: hostsThere(d), argv: startThere(d), needsNode: needsNode(d) },
      ...(s.runId === undefined ? {} : { runId: s.runId }),
      first: new TextEncoder().encode(surroundings({ ...d.env, ...secrets })),
      refused: (host: string) => this.#p.onRefused(server, host),
    };
    try {
      return await there.serve(ask, signal);
    } catch (e) {
      // Before its first word nothing says anything against the server: that Mac was not there, or not free.
      if (!(e instanceof XinuError)) throw e;
      const reason = e.code === 'unsupported' ? 'not_supported' : 'server_unreachable';
      throw new NotThere(e.code, e.message, { reason });
    }
  }

  /** At most four at a time. One that rests makes room; when all work, the next waits a while. */
  async #place(signal: AbortSignal): Promise<void> {
    if (this.#isClosed) throw new NotSent('tool_failed', 'Xinu Bot is stopping', STOPPED);
    // The stop may have come while the program before was ending.
    if (signal.aborted) throw new NotSent('tool_failed', 'the server was stopped', STOPPED);
    if (this.#places < MOST_AT_ONCE) return void (this.#places += 1);
    const mine = Promise.withResolvers<void>();
    const take = (): void => {
      this.#places += 1;
      mine.resolve();
    };
    this.#waiting.add(take);
    const refuse = (e: XinuError): void => {
      if (this.#waiting.delete(take)) mine.reject(e);
    };
    const timer = this.#p.clock.setTimer(WAIT_MS, () =>
      refuse(new NotSent('lease_limit', 'four local servers are at work already. Try again in a moment')),
    );
    const cancel = (): void => refuse(new NotSent('tool_failed', 'the server was stopped', STOPPED));
    signal.addEventListener('abort', cancel, { once: true });
    this.#makeRoom();
    try {
      await mine.promise;
    } finally {
      timer.cancel();
      signal.removeEventListener('abort', cancel);
    }
  }
  #next(): void {
    const [first] = this.#waiting;
    if (first === undefined || this.#places >= MOST_AT_ONCE) return;
    this.#waiting.delete(first);
    first();
  }
  #makeRoom(): void {
    if (this.#waiting.size === 0) return;
    const [rests] = [...this.#up].filter(([, r]) => r.uses === 0).sort(([, a], [, b]) => a.usedAt - b.usedAt);
    if (rests !== undefined) void this.stop(rests[0], 'room');
  }

  #checkFailures(server: string): void {
    if (this.#isClosed) throw new NotSent('tool_failed', 'Xinu Bot is stopping', STOPPED);
    if (this.#recent(server).length >= MOST_FAILURES)
      throw new NotSent('tool_failed', 'the server failed too often and rests for a few minutes', {
        reason: 'server_unreachable',
      });
  }
  #recent(server: string): number[] {
    const since = this.#p.clock.elapsed() - FAILURES_MS;
    return (this.#failures.get(server) ?? []).filter((at) => at > since);
  }
  #failed(server: string): void {
    const all = [...this.#recent(server), this.#p.clock.elapsed()];
    this.#failures.set(server, all);
    if (all.length === MOST_FAILURES) this.#p.onStopped(server, 'failed_starts');
  }
  #stopForNow(server: string, why: 'bad_protocol'): void {
    const at = this.#p.clock.elapsed();
    this.#failures.set(
      server,
      Array.from({ length: MOST_FAILURES }, () => at),
    );
    this.#p.onStopped(server, why);
  }

  #gone(server: string, r: Running): void {
    r.idle?.cancel();
    if (this.#up.get(server) !== r) return;
    this.#up.delete(server);
    this.#drop(server, r.held);
    this.#leaving.set(r, server);
    r.end.abort();
    void r.gone.then(() => this.#leaving.delete(r));
  }

  /** Ends it with everything it has started. Whatever it was asked ends first. */
  stop(server: string, reason: string): Promise<void> {
    for (const [waiting, name] of this.#replacements) if (name === server) waiting.abort();
    const known = this.#stopping.get(server);
    if (known !== undefined) return known;
    const end = this.#stop(server, reason).finally(() => this.#stopping.delete(server));
    this.#stopping.set(server, end);
    return end;
  }
  async #stop(server: string, reason: string): Promise<void> {
    this.#starting.get(server)?.abort();
    await this.#running.get(server)?.up.catch(() => undefined);
    const r = this.#up.get(server);
    if (r !== undefined) {
      this.#gone(server, r);
      this.#p.audit(server, 'stop', { reason });
      await r.child.kill();
    }
    await Promise.all(this.#exits(server));
  }
  /** The owner has looked at it: it may be tried again at once. */
  forgive(server: string): void {
    this.#failures.delete(server);
  }
  async close(): Promise<void> {
    this.#isClosed = true;
    await Promise.all(
      [...new Set([...this.#running.keys(), ...this.#starting.keys(), ...this.#leaving.values()])].map((s) =>
        this.stop(s, 'daemon'),
      ),
    );
  }
}
/** The bot's own Mac was not there for it. */
class NotThere extends NotSent {}
/** Refusals that say nothing against the server. */
const OURS = new Set([
  'sandbox_unavailable',
  'unsupported',
  'lease_limit',
  'paused',
  'invalid_argument',
  'not_found',
  'policy_blocked',
  'superseded',
]);

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new NotSent('tool_failed', 'stopped before it began', STOPPED));
  return new Promise((resolve, reject) => {
    const cancel = (): void => reject(new NotSent('tool_failed', 'stopped before it began', STOPPED));
    signal.addEventListener('abort', cancel, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}
