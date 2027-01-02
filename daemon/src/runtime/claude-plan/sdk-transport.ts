/**
 * The real adapter over `@anthropic-ai/claude-agent-sdk`, loaded on first use so hermetic tests (which inject a fake
 * transport) and CI never pull the SDK's native Claude Code binary. Adding the pinned SDK (and `zod`) as dependencies
 * is an owner-gated step recorded in `dependencies.md`; until then this file is never imported by a test.
 *
 * The SDK's own types are not installed in CI, so this file states the small structural types it needs and confines the
 * one cast from the dynamic `import()` to `load()`. Everything else is typed against our own `transport.ts` shapes.
 *
 * Docs read 2026-12-23 (code.claude.com/docs/en/agent-sdk/typescript): `query({ prompt, options })` where a streaming
 * `AsyncIterable<SDKUserMessage>` prompt is streaming-input mode; `createSdkMcpServer`/`tool`; `canUseTool`;
 * `includePartialMessages`; `systemPrompt` string replaces the built-in prompt; `settingSources: []`;
 * `interrupt`. Each Xinu MCP tool is given its own flat `{ op, …fields }` input shape, built from its `inputSchema`,
 * so the child sees the real operations and fields rather than a blind wrapper (N5).
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ToolDeliveries } from '../tool-deliveries.ts';
import { XinuError } from '../../errors.ts';
import type { Json, JsonObject } from '@xinu/proto';
import type {
  SdkInitResult,
  SdkMcpServerConfig,
  SdkMessage,
  SdkToolResult,
  SdkUserMessage,
  SubscriptionSession,
  SubscriptionTransport,
  TransportOptions,
} from './transport.ts';

const ZOD_SPECIFIER = 'zod';

/** The minimal Zod surface this adapter uses to describe each tool's flat `{ op, …fields }` input (N5). */
interface ZodType {
  optional(): ZodType;
}
interface ZodLike {
  string(): ZodType;
  number(): ZodType;
  boolean(): ZodType;
  enum(values: [string, ...string[]]): ZodType;
  record(key: ZodType, value: ZodType): ZodType;
  unknown(): ZodType;
}
type ZodRawShape = Record<string, ZodType>;

/** An opaque handle the SDK returns from `tool()` and `createSdkMcpServer()`; we only pass them back to the SDK. */
type SdkToolDef = { readonly __sdkTool: unique symbol };
type SdkServerHandle = { readonly __sdkServer: unique symbol };

/** The account block of the SDK's initialization result; we read the owner's email and organization to catch a login swap. */
interface SdkInitRaw {
  account?: { email?: string; organization?: string } | null;
}
/** The async iterator the SDK's `query()` returns, plus the controls streaming-input mode adds. */
interface SdkQuery extends AsyncIterable<SdkMessage> {
  initializationResult(): Promise<SdkInitRaw>;
  interrupt(): Promise<unknown>;
  close?(): void;
}

/** The SDK query options this adapter sets. Mirrors `TransportOptions` but with the SDK's own server/tool handles. */
interface SdkQueryOptions extends Omit<TransportOptions, 'mcpServers'> {
  mcpServers: Record<string, SdkServerHandle>;
}

interface Sdk {
  query(o: { prompt: AsyncIterable<SdkUserMessage>; options: SdkQueryOptions }): SdkQuery;
  tool(
    name: string,
    description: string,
    shape: ZodRawShape,
    handler: (args: JsonObject, extra?: { requestId?: unknown }) => Promise<SdkToolResult>,
    extras: { annotations: { readOnlyHint: boolean; destructiveHint: boolean } },
  ): SdkToolDef;
  createSdkMcpServer(o: {
    name: string;
    version?: string;
    tools: SdkToolDef[];
    alwaysLoad?: boolean;
  }): SdkServerHandle;
}

/**
 * Loads the SDK and its `zod` from the installed runtime folder alone (ruling 1, N17): `entry` is the SDK's own file,
 * and `zod` is resolved beside it, never from any ambient `node_modules`. The one cast from the dynamic `import()` is
 * confined here.
 */
async function load(entry: string): Promise<{ sdk: Sdk; z: ZodLike }> {
  try {
    const sdk = (await import(pathToFileURL(entry).href)) as Sdk;
    const zodPath = createRequire(entry).resolve(ZOD_SPECIFIER);
    const z = ((await import(pathToFileURL(zodPath).href)) as { z: ZodLike }).z;
    return { sdk, z };
  } catch (e) {
    throw new XinuError(
      'unsupported',
      `the Claude runtime could not be loaded from its folder (${e instanceof Error ? e.message : String(e)})`,
    );
  }
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One JSON-Schema field as the Zod type shown to the child, so the model sees the real shape of each field (N5). */
function zodField(z: ZodLike, field: Json): ZodType {
  if (!isObject(field)) return z.unknown();
  const en = field['enum'];
  if (Array.isArray(en) && en.length > 0 && en.every((v) => typeof v === 'string'))
    return z.enum(en as [string, ...string[]]);
  const type = typeof field['type'] === 'string' ? field['type'] : '';
  if (type === 'string') return z.string();
  if (type === 'number' || type === 'integer') return z.number();
  if (type === 'boolean') return z.boolean();
  // Objects, arrays and unions keep their JSON in the executor's own check; the child need only pass them through.
  return z.unknown();
}

/**
 * Each tool's flat input shape, from its own `inputSchema` (the `{ op, …fields }` schema `modelSchema` builds): a
 * required `op` carrying the operations, and every operation's fields as optional ones, so the child calls each tool
 * in the native form rather than a blind `{ operation, args }` wrapper (N5). The executor still checks the exact
 * arguments; this only tells the model the shape.
 */
function shapeOf(z: ZodLike, inputSchema: JsonObject): ZodRawShape {
  const props = isObject(inputSchema['properties']) ? inputSchema['properties'] : {};
  const required = new Set(
    Array.isArray(inputSchema['required'])
      ? inputSchema['required'].filter((x): x is string => typeof x === 'string')
      : [],
  );
  const shape: ZodRawShape = {};
  for (const [name, field] of Object.entries(props)) {
    const t = zodField(z, field);
    shape[name] = required.has(name) ? t : t.optional();
  }
  // A tool with no readable schema still accepts a call; the executor is the authority on its arguments.
  if (Object.keys(shape).length === 0) {
    shape['op'] = z.string().optional();
    shape['args'] = z.record(z.string(), z.unknown()).optional();
  }
  return shape;
}

/** Builds the SDK MCP server from the lockdown-built config, each Xinu handler behind its own flat input shape (N5). */
function buildServer(
  sdk: Sdk,
  z: ZodLike,
  config: SdkMcpServerConfig,
  calls: ToolDeliveries<SdkToolResult>,
): SdkServerHandle {
  const tools = config.tools.map((t) =>
    sdk.tool(
      t.name,
      t.description,
      shapeOf(z, t.inputSchema),
      (args, extra) =>
        calls.run(extra?.requestId, t.name, args, () => t.handler(args)) ??
        Promise.resolve({
          content: [
            {
              type: 'text' as const,
              text: 'The call is outside this turn or conflicts with another request.',
            },
          ],
          isError: true,
        }),
      {
        annotations: t.annotations,
      },
    ),
  );
  return sdk.createSdkMcpServer({
    name: config.name,
    version: config.version,
    tools,
    alwaysLoad: config.alwaysLoad,
  });
}

/** A transport backed by the real SDK. Call it once with the installed SDK's entry file; it loads the SDK then. */
export async function createSdkTransport(entry: string): Promise<SubscriptionTransport> {
  const { sdk, z } = await load(entry);
  return {
    open(o: TransportOptions): SubscriptionSession {
      const calls = new ToolDeliveries<SdkToolResult>();
      const inbox: (SdkUserMessage | null)[] = [];
      const gates = new WeakMap<SdkUserMessage, () => boolean>();
      let wake: (() => void) | null = null;
      const prompt = (async function* (): AsyncIterable<SdkUserMessage> {
        for (;;) {
          const next = inbox.shift();
          if (next !== undefined) {
            if (next === null) return;
            if (gates.get(next)?.() === false) return;
            calls.begin();
            yield next;
            continue;
          }
          await new Promise<void>((r) => (wake = r));
        }
      })();
      const xinuConfig = o.mcpServers['xinu'];
      const server = buildServer(
        sdk,
        z,
        xinuConfig ?? { name: 'xinu', version: '1', tools: [], alwaysLoad: true },
        calls,
      );
      const q = sdk.query({ prompt, options: { ...o, mcpServers: { xinu: server } } });
      const wakeUp = (): void => {
        const w = wake;
        wake = null;
        w?.();
      };
      return {
        messages: async function* () {
          for await (const m of q) {
            if (m.type === 'result') calls.end();
            yield m;
          }
        },
        gatesSend: true,
        push: (m, gate) => {
          if (gate !== undefined) gates.set(m, gate);
          inbox.push(m);
          wakeUp();
        },
        initializationResult: async (): Promise<SdkInitResult> => {
          const raw = await q.initializationResult();
          const account = raw.account ?? null;
          return {
            account:
              account === null
                ? null
                : {
                    ...(typeof account.email === 'string' ? { email: account.email } : {}),
                    ...(typeof account.organization === 'string'
                      ? { organization: account.organization }
                      : {}),
                  },
          };
        },
        interrupt: async () => void (await q.interrupt()),
        close: async () => {
          calls.end();
          inbox.push(null);
          wakeUp();
          await Promise.resolve(q.close?.());
        },
      };
    },
  };
}
