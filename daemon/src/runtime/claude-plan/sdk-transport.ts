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
 * `includePartialMessages`; `systemPrompt` string replaces the built-in prompt; `settingSources: []`; `setModel`;
 * `interrupt`. Every Xinu MCP tool takes the same `{ operation, args }` input, so one Zod shape serves all of them.
 */
import { XinuError } from '../../errors.ts';
import type { JsonObject } from './contracts.ts';
import type {
  SdkMcpServerConfig,
  SdkMessage,
  SdkToolResult,
  SdkUserMessage,
  SubscriptionSession,
  SubscriptionTransport,
  TransportOptions,
} from './transport.ts';

const SDK_SPECIFIER = '@anthropic-ai/claude-agent-sdk';
const ZOD_SPECIFIER = 'zod';

/** The minimal Zod surface this adapter uses to describe the shared `{ operation, args }` tool input. */
interface ZodType {
  optional(): ZodType;
}
interface ZodLike {
  string(): ZodType;
  record(key: ZodType, value: ZodType): ZodType;
  unknown(): ZodType;
}
type ZodRawShape = Record<string, ZodType>;

/** An opaque handle the SDK returns from `tool()` and `createSdkMcpServer()`; we only pass them back to the SDK. */
type SdkToolDef = { readonly __sdkTool: unique symbol };
type SdkServerHandle = { readonly __sdkServer: unique symbol };

/** The async iterator the SDK's `query()` returns, plus the controls streaming-input mode adds. */
interface SdkQuery extends AsyncIterable<SdkMessage> {
  interrupt(): Promise<unknown>;
  setModel(model: string | undefined): Promise<unknown>;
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
    handler: (args: JsonObject) => Promise<SdkToolResult>,
    extras: { annotations: { readOnlyHint: boolean; destructiveHint: boolean } },
  ): SdkToolDef;
  createSdkMcpServer(o: {
    name: string;
    version?: string;
    tools: SdkToolDef[];
    alwaysLoad?: boolean;
  }): SdkServerHandle;
}

async function load(): Promise<{ sdk: Sdk; z: ZodLike }> {
  try {
    const sdk = (await import(SDK_SPECIFIER)) as Sdk;
    const z = ((await import(ZOD_SPECIFIER)) as { z: ZodLike }).z;
    return { sdk, z };
  } catch {
    throw new XinuError(
      'unsupported',
      'the Claude Agent SDK is not installed; add it with the owner’s go-ahead',
    );
  }
}

/** Builds the SDK MCP server from the lockdown-built config, keeping each Xinu handler behind the shared Zod shape. */
function buildServer(sdk: Sdk, z: ZodLike, config: SdkMcpServerConfig): SdkServerHandle {
  const shape: ZodRawShape = {
    operation: z.string().optional(),
    args: z.record(z.string(), z.unknown()).optional(),
  };
  const tools = config.tools.map((t) =>
    sdk.tool(t.name, t.description, shape, (args) => t.handler(args), { annotations: t.annotations }),
  );
  return sdk.createSdkMcpServer({
    name: config.name,
    version: config.version,
    tools,
    alwaysLoad: config.alwaysLoad,
  });
}

/** A transport backed by the real SDK. Call `createSdkTransport()` once; it loads the SDK then. */
export async function createSdkTransport(): Promise<SubscriptionTransport> {
  const { sdk, z } = await load();
  return {
    open(o: TransportOptions): SubscriptionSession {
      const inbox: (SdkUserMessage | null)[] = [];
      let wake: (() => void) | null = null;
      const prompt = (async function* (): AsyncIterable<SdkUserMessage> {
        for (;;) {
          const next = inbox.shift();
          if (next !== undefined) {
            if (next === null) return;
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
      );
      const q = sdk.query({ prompt, options: { ...o, mcpServers: { xinu: server } } });
      const wakeUp = (): void => {
        const w = wake;
        wake = null;
        w?.();
      };
      return {
        messages: () => q,
        push: (m) => {
          inbox.push(m);
          wakeUp();
        },
        interrupt: async () => void (await q.interrupt()),
        setModel: async (m) => void (await q.setModel(m)),
        close: async () => {
          inbox.push(null);
          wakeUp();
          await Promise.resolve(q.close?.());
        },
      };
    },
  };
}
