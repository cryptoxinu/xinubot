/**
 * Builds the SDK `query()` options that switch everything of Claude Code's own off and leave only Xinu's tools behind
 * the policy gate. A pure function, so `lockdown_golden` pins it. The measurements (spike-results/L39.md) show the
 * built-ins survive `--restricted`, so the empty built-in allow-list (`tools: []`) is the lever that keeps them all
 * out — even ones a later SDK adds — and `disallowedTools` is a named belt-and-suspenders; the real guarantee is the
 * tool-list check and the gate in `runtime.ts`/`gate.ts` (R-147).
 */
import { XinuError } from '../../errors.ts';
import type { PlanSpec } from './plan.ts';
import type { CanUseTool, SdkMcpServerConfig, TransportOptions } from './transport.ts';

/** Claude Code's built-in tools, removed from the child's context. The tool-list check catches any that reappear. */
export const BUILTIN_TOOLS: readonly string[] = [
  'Task',
  'Bash',
  'BashOutput',
  'KillBash',
  'Edit',
  'MultiEdit',
  'Glob',
  'Grep',
  'Read',
  'Write',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'TodoWrite',
  'Skill',
  'ToolSearch',
  'ListMcpResources',
  'ReadMcpResource',
  'Workflow',
  'Monitor',
] as const;

export interface LockdownInput {
  server: SdkMcpServerConfig;
  canUseTool: CanUseTool;
  maxTurns: number;
  /** The base environment to start from (the module passes `process.env` with secrets already stripped). */
  baseEnv: Readonly<Record<string, string | undefined>>;
  /** Absolute path to the installed `claude`, or omitted to use the SDK's bundled binary. */
  executable?: string | undefined;
}

/** Names that must never be in the child environment: a key would bill a key, not the plan (R-147). */
export const FORBIDDEN_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
] as const;

/** Variables worth carrying into the clean child env. Nothing else is passed through. */
const CARRY_ENV = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM'] as const;

/**
 * The environment of the vendor's program for one sign-in, whether it talks or signs somebody in: the program finds a
 * login again only where it was made with the same settings.
 */
export function programEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
  loginDir: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of CARRY_ENV) {
    const v = baseEnv[k];
    if (typeof v === 'string') env[k] = v;
  }
  // Explicit, documented settings only. The login lives in this profile's own folder; the owner's ~/.claude is never read.
  env['CLAUDE_CONFIG_DIR'] = loginDir;
  // Identify honestly in the user-agent; never a rewrite that imitates another product (D07, R-147).
  env['CLAUDE_AGENT_SDK_CLIENT_APP'] = 'xinu-bot';
  env['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'] = '1';
  env['DISABLE_AUTOUPDATER'] = '1';
  env['DISABLE_TELEMETRY'] = '1';
  for (const k of FORBIDDEN_ENV) {
    if (baseEnv[k] !== undefined) {
      // The caller handed us a dirty base env; refuse rather than silently draw from a key.
      throw new XinuError('invalid_argument', `the child environment must not carry ${k}`);
    }
  }
  return env;
}

export function lockdown(spec: PlanSpec, o: LockdownInput): TransportOptions {
  if (spec.systemPrompt.length === 0) {
    throw new XinuError('invalid_argument', 'the claude-plan prefix is empty');
  }
  const env = programEnv(o.baseEnv, spec.loginDir);
  // settingSources:[] does NOT reach auto memory or the claude.ai connectors (SDK settings docs, read 2026-12-23):
  // disable each by its own documented lever, so the child loads no owner memory file and no claude.ai MCP server.
  env['CLAUDE_CODE_DISABLE_AUTO_MEMORY'] = '1';
  env['ENABLE_CLAUDEAI_MCP_SERVERS'] = 'false';
  // The program reads an `@path` out of a message and expands it into a file read, past our tools and filter; this
  // documented switch turns that off, so a path the owner — or a tool's own answer — names is never opened (LN-22).
  env['CLAUDE_CODE_DISABLE_ATTACHMENTS'] = '1';
  return {
    model: spec.model,
    ...(spec.effort === undefined ? {} : { effort: spec.effort }),
    systemPrompt: spec.systemPrompt,
    settingSources: [],
    strictMcpConfig: true,
    // An empty built-in allow-list: none of Claude Code's own tools loads, including any (Workflow, Monitor, …) that a
    // later SDK adds and that a fixed deny list would miss (N18). The deny list below stays as a named backstop.
    tools: [],
    disallowedTools: BUILTIN_TOOLS,
    allowedTools: [],
    mcpServers: { xinu: o.server },
    hooks: {},
    agents: {},
    permissionMode: 'default',
    // The daemon's history is the one truth; never leave the conversation on disk in the settings folder (LN-10).
    persistSession: false,
    includePartialMessages: true,
    // Turn off the program's own command parsing: a `/command` or skill the program finds in a message is never run
    // by the program itself (LN-22). The other ways the program interprets a message by itself are closed too:
    //  - `@path` file reads: `CLAUDE_CODE_DISABLE_ATTACHMENTS=1` above, plus the closing block the message builder adds.
    //  - `!bash` is an interactive-REPL feature, not parsed in streaming-input SDK use, and the Bash tool is denied anyway.
    //  - `#memory`: `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, `settingSources: []` and `persistSession: false` keep it from any memory file.
    //  - a `CLAUDE.md` in the work folder: the work folder is a fresh empty temp dir made per session, and `settingSources: []`
    //    loads no project/local settings, so none is read.
    //  - hooks and the user's home settings: `hooks: {}`, `settingSources: []` and `CLAUDE_CONFIG_DIR` pointing at this
    //    profile's own login folder (never `~/.claude`) mean no hook, status line or home setting is loaded.
    extraArgs: { 'disable-slash-commands': null },
    maxTurns: o.maxTurns,
    env,
    cwd: spec.workDir,
    ...(o.executable === undefined ? {} : { pathToClaudeCodeExecutable: o.executable }),
    canUseTool: o.canUseTool,
  };
}
