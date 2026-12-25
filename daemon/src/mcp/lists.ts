import { canonicalJson } from '@xinu/proto/signing';
import type { Json } from '@xinu/proto';
import { findRow } from '../connections/rows.ts';
import type { Reader } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { type McpClient } from './client.ts';
import { type Server, type ToolsNow, changeServer, serverById, signedTool } from './rows.ts';
import { type OfferedTool, readTools } from './tools.ts';

const MINUTE = 60_000;
/** After so long without a call it counts as a new connection (rule 20). */
const IDLE_MS = 5 * MINUTE;
/** However long a server says that its list holds. */
const [AT_LEAST_MS, AT_MOST_MS] = [MINUTE, 24 * 60 * MINUTE];
const UNSAID_MS = 60 * MINUTE;

/** The lists of tools: when one is read again, and what is kept of it. All times are of this process alone. */
export class Lists {
  readonly #store: () => Store;
  readonly #clock: Clock;
  readonly #clean: (text: string) => string;
  /** On `clock.elapsed()`. */
  readonly #read = new Map<string, { at: number; usedAt: number; ttlMs: number }>();

  constructor(o: { store: () => Store; clock: Clock; clean: (text: string) => string }) {
    [this.#store, this.#clock, this.#clean] = [o.store, o.clock, o.clean];
  }

  /** The next use looks at the list first. */
  flag(server: string): void {
    this.#read.delete(server);
  }
  isStale(server: string): boolean {
    const now = this.#clock.elapsed();
    const last = this.#read.get(server);
    return last === undefined || now - last.usedAt > IDLE_MS || now - last.at > last.ttlMs;
  }
  used(server: string): void {
    const last = this.#read.get(server);
    if (last !== undefined) last.usedAt = this.#clock.elapsed();
  }

  /** Asks the server for its tools and writes down what is not as it was. Null when its row is gone meanwhile. */
  async refresh(s: Server, client: McpClient, o: { signal: AbortSignal }): Promise<Server | null> {
    const timeoutMs = s.definition.startupTimeoutSec * 1000;
    const { given, ttlMs } = await client.tools({ ...o, timeoutMs });
    const { list, leftOut } = readTools(given, {
      isRemote: s.definition.kind === 'remote',
      clean: this.#clean,
    });
    const elapsed = this.#clock.elapsed();
    const holds = Math.min(AT_MOST_MS, Math.max(AT_LEAST_MS, ttlMs ?? UNSAID_MS));
    this.#read.set(s.server, { at: elapsed, usedAt: elapsed, ttlMs: holds });
    const tools: ToolsNow = {
      ...{ at: this.#clock.now(), list, leftOut, hasResources: client.hasResources },
    };
    return this.#store().tx((t) => {
      const row = findRow(t, s.id);
      if (row === null || row.state === 'removing') return null;
      const now = serverById(t, s.id);
      if (now === null) return null;
      const seen = { ...tools, list: list.map((x) => withBefore(t, now, x)) };
      if (!isAsBefore(now.tools, seen)) changeServer(t, this.#clock, s.id, { tools: seen });
      return serverById(t, s.id);
    });
  }
}
/** The tool with what the owner has signed under its name, so that the sheet can say what became of it. */
function withBefore(r: Reader, s: Server, tool: OfferedTool): OfferedTool {
  const signed = signedTool(r, s.server, tool.name)?.toolDigest;
  if (signed === undefined || signed === tool.digest) return tool;
  const last = s.tools?.list.find((x) => x.name === tool.name);
  if (last === undefined) return tool;
  const { before = last, ...its } = last;
  const old = its.digest === signed ? its : before;
  if (old.digest !== signed) return tool;
  return { ...tool, before: old };
}
const isAsBefore = (a: ToolsNow | undefined, b: ToolsNow): boolean =>
  a !== undefined &&
  canonicalJson({ ...a, at: 0 } as unknown as Json) === canonicalJson({ ...b, at: 0 } as unknown as Json);
