import { mkdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { JOB_LIMITS, type SandboxRunner, type ServerChild } from '../tools/shell/runner.ts';
import type { EgressProxy } from '../web/egress/proxy.ts';
import { McpClient, NotSent, STOPPED } from './client.ts';
import type { LocalServer } from './config.ts';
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
  definition: LocalServer;
}
export interface LocalParts {
  clock: Clock;
  log: Logger;
  sandbox: () => SandboxRunner | null;
  /** Until the part of the program that brings the sandbox works or is off: at a start it comes after this one. */
  ready: () => Promise<unknown>;
  proxy: () => EgressProxy;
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

interface Running {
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
  readonly #running = new Map<string, Promise<Running>>();
  /** Everything that has a place, up or on its way up or down. */
  #places = 0;
  readonly #waiting = new Set<() => void>();
  readonly #failures = new Map<string, number[]>();
  readonly #up = new Map<string, Running>();
  readonly #starting = new Map<string, AbortController>();
  /** On their way down, each until nothing of it is left. */
  readonly #leaving = new Map<Running, string>();
  #isClosed = false;

  constructor(p: LocalParts) {
    this.#p = p;
  }

  /** The names of those that run. */
  running(): string[] {
    return [...this.#up.keys()];
  }

  /** Works with the server, which is started if need be. `fresh` is true for whoever started it. */
  async use<T>(
    server: string,
    spec: () => Promise<LocalSpec>,
    signal: AbortSignal,
    fn: (c: McpClient, isNew: boolean) => Promise<T>,
  ): Promise<T> {
    let isNew = false;
    const known = this.#running.get(server);
    const starting =
      known ??
      this.#start(server, spec).finally(() => {
        this.#starting.delete(server);
      });
    if (known === undefined) {
      isNew = true;
      this.#running.set(server, starting);
      starting.catch(() => {
        if (this.#running.get(server) === starting) this.#running.delete(server);
      });
    }
    const r = await untilAborted(starting, signal);
    r.idle?.cancel();
    r.idle = null;
    r.uses += 1;
    try {
      return await fn(r.client, isNew);
    } finally {
      r.uses -= 1;
      r.usedAt = this.#p.clock.elapsed();
      if (r.uses === 0) {
        r.idle = this.#p.clock.setTimer(IDLE_MS, () => void this.stop(server, 'idle'));
        this.#makeRoom();
      }
    }
  }

  async #start(server: string, spec: () => Promise<LocalSpec>): Promise<Running> {
    const { clock, log } = this.#p;
    this.#checkFailures(server);
    const end = new AbortController();
    this.#starting.set(server, end);
    await this.#place(end.signal);
    let hasPlace = true;
    const leave = (): void => {
      if (!hasPlace) return;
      hasPlace = false;
      this.#places -= 1;
      this.#next();
    };
    const folder = join(this.#p.jobs, `${server}-${randomUUID()}`);
    let credential: string | null = null;
    let child: ServerChild | null = null;
    const clear = async (): Promise<void> => {
      if (credential !== null) this.#p.proxy().revoke(credential);
      credential = null;
      if (this.#p.sandbox()?.isAlive(folder) !== true)
        await rm(folder, { recursive: true, force: true }).catch((e: unknown) => log.error('mcp.clear', e));
      leave();
    };
    try {
      const s = await spec();
      await untilAborted(this.#p.ready(), end.signal);
      const sandbox = this.#p.sandbox();
      if (sandbox === null || !(await sandbox.available()))
        throw new NotSent('sandbox_unavailable', 'there is no sandbox on this Mac to run the server in');
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const { node, developer } = this.#p;
      const launch = prepare({ ...s, folder, node, developer });
      const { networkHosts, startupTimeoutSec } = s.definition;
      const proxy =
        networkHosts.length === 0
          ? undefined
          : await this.#p.proxy().issue({ client: 'child', space: s.space, allowedHosts: networkHosts });
      credential = proxy?.id ?? null;
      child = await sandbox.serve(
        {
          ...{ ...launch, folder, limits: { ...JOB_LIMITS, timeoutMs: Infinity } },
          ...(proxy === undefined ? {} : { proxy }),
        },
        end.signal,
      );
      const line = new StdioLine(child, clock, new OwnKey(s.secrets));
      line.onNotice = (method) => {
        if (method === 'notifications/tools/list_changed') this.#p.onChanged(server);
      };
      const client = new McpClient(line);
      await client.connect({ signal: end.signal, timeoutMs: startupTimeoutSec * 1000 });
      const { exited } = child;
      const running: Running = {
        ...{ client, line, child, uses: 0, idle: null, usedAt: clock.elapsed(), end },
        gone: exited.catch(() => undefined).then(clear),
      };
      this.#up.set(server, running);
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
      const own = e instanceof XinuError && OURS.has(e.code);
      if (!own) this.#failed(server);
      if (own) throw e instanceof NotSent ? e : new NotSent(e.code, e.message, e.details);
      log.error('mcp.start', e, { server });
      throw new NotSent('tool_failed', 'the server did not start', { reason: 'server_unreachable' });
    }
  }

  /** At most four at a time. One that rests makes room; when all work, the next waits a while. */
  async #place(signal: AbortSignal): Promise<void> {
    if (this.#isClosed) throw new NotSent('tool_failed', 'Xinu Bot is stopping', STOPPED);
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
    this.#running.delete(server);
    this.#leaving.set(r, server);
    r.end.abort();
    void r.gone.then(() => this.#leaving.delete(r));
  }

  /** Ends it with everything it has started. Whatever it was asked ends first. */
  async stop(server: string, reason: string): Promise<void> {
    this.#starting.get(server)?.abort();
    await this.#running.get(server)?.catch(() => undefined);
    const r = this.#up.get(server);
    if (r !== undefined) {
      this.#gone(server, r);
      this.#p.audit(server, 'stop', { reason });
      await r.child.kill();
    }
    await Promise.all([...this.#leaving].filter(([, of]) => of === server).map(([x]) => x.gone));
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
/** Refusals that say nothing against the server. */
const OURS = new Set([
  'sandbox_unavailable',
  'unsupported',
  'lease_limit',
  'paused',
  'invalid_argument',
  'not_found',
  'policy_blocked',
]);

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new NotSent('tool_failed', 'stopped before it began', STOPPED));
  return new Promise((resolve, reject) => {
    const cancel = (): void => reject(new NotSent('tool_failed', 'stopped before it began', STOPPED));
    signal.addEventListener('abort', cancel, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}
