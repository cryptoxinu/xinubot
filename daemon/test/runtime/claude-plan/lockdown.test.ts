import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUILTIN_TOOLS, FORBIDDEN_ENV, lockdown } from '../../../src/runtime/claude-plan/lockdown.ts';
import type { PlanSpec } from '../../../src/runtime/claude-plan/plan.ts';
import type { CanUseTool, SdkMcpServerConfig } from '../../../src/runtime/claude-plan/transport.ts';

const spec = (over: Partial<PlanSpec> = {}): PlanSpec => ({
  model: 'claude-sonnet-5-6',
  profile: 'default',
  systemPrompt: 'You are Xinu.',
  loginDir: '/profiles/default',
  workDir: '/work/th-1',
  ...over,
});

const server: SdkMcpServerConfig = { name: 'xinu', version: '1', tools: [], alwaysLoad: true };
const gate: CanUseTool = () => Promise.resolve({ behavior: 'allow' });
const base = { server, canUseTool: gate, maxTurns: 10, baseEnv: { PATH: '/usr/bin', HOME: '/home/x' } };

test('claude-plan.lockdown: only the chosen effort differs from the locked defaults', () => {
  const defaults = lockdown(spec(), base);
  assert.ok(!('effort' in defaults));
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'] as const)
    assert.deepEqual(lockdown(spec({ effort }), base), { ...defaults, effort });
});

test('claude-plan.lockdown: everything of Claude Code’s own is switched off', () => {
  const o = lockdown(spec(), base);
  assert.equal(o.model, 'claude-sonnet-5-6', 'the bot’s chosen model is carried to the SDK options');
  assert.deepEqual(o.settingSources, [], 'no user/project/local settings are read');
  assert.equal(o.strictMcpConfig, true);
  assert.deepEqual(
    o.tools,
    [],
    'the built-in allow-list is empty, so none of Claude Code’s own tools loads (N18)',
  );
  assert.deepEqual(o.disallowedTools, BUILTIN_TOOLS, 'every known built-in is also named in the deny list');
  assert.deepEqual(o.allowedTools, [], 'nothing is pre-approved; every call falls through the gate');
  assert.deepEqual(o.hooks, {}, 'no hooks');
  assert.deepEqual(o.agents, {}, 'no sub-agents');
  assert.equal(o.permissionMode, 'default');
  assert.equal(o.includePartialMessages, true);
  assert.deepEqual(Object.keys(o.mcpServers), ['xinu'], 'only Xinu’s server is offered');
});

test('claude-plan.lockdown: §5.1 the built-ins are kept out — Bash and the rest are denied, the allow-list is empty', () => {
  const o = lockdown(spec(), base);
  assert.deepEqual(o.tools, [], 'no built-in may load, whatever a later SDK adds');
  for (const name of ['Bash', 'Read', 'Write', 'WebFetch', 'Workflow', 'Monitor'])
    assert.ok(BUILTIN_TOOLS.includes(name), `${name} is named in the deny-list backstop`);
});

test('claude-plan.lockdown: the custom system prompt replaces the built-in one, and an empty one is refused', () => {
  assert.equal(lockdown(spec({ systemPrompt: 'Prefix.' }), base).systemPrompt, 'Prefix.');
  assert.throws(() => lockdown(spec({ systemPrompt: '' }), base), /prefix is empty/);
});

test('claude-plan.lockdown: the login folder is this profile’s, and identity is honest, never a rewrite', () => {
  const o = lockdown(spec({ loginDir: '/profiles/work' }), base);
  assert.equal(o.env['CLAUDE_CONFIG_DIR'], '/profiles/work', 'the owner’s ~/.claude is never read');
  assert.equal(
    o.env['CLAUDE_AGENT_SDK_CLIENT_APP'],
    'xinu-bot',
    'identifies as itself, not as another product',
  );
});

test('claude-plan.lockdown: auto memory and the claude.ai connectors are disabled, which settingSources does not reach', () => {
  const o = lockdown(spec(), base);
  assert.equal(o.env['CLAUDE_CODE_DISABLE_AUTO_MEMORY'], '1', 'the child loads no owner memory file');
  assert.equal(o.env['ENABLE_CLAUDEAI_MCP_SERVERS'], 'false', 'no claude.ai connector is pulled in');
  assert.equal(o.strictMcpConfig, true, 'only the configured MCP servers are used');
});

test('claude-plan.lockdown: only named variables carry over, and no key ever reaches the child', () => {
  const o = lockdown(spec(), {
    ...base,
    baseEnv: { PATH: '/usr/bin', HOME: '/home/x', SECRET_THING: 'nope', LANG: 'en_US.UTF-8' },
  });
  assert.equal(o.env['PATH'], '/usr/bin');
  assert.equal(o.env['HOME'], '/home/x');
  assert.equal(o.env['LANG'], 'en_US.UTF-8');
  assert.equal(o.env['SECRET_THING'], undefined, 'an unlisted variable is not carried into the child');
  for (const k of FORBIDDEN_ENV) assert.equal(o.env[k], undefined);
});

test('claude-plan.lockdown: a dirty base env with a key that would bill a key is refused', () => {
  for (const k of FORBIDDEN_ENV) {
    assert.throws(
      () => lockdown(spec(), { ...base, baseEnv: { PATH: '/usr/bin', [k]: 'sk-xxx' } }),
      new RegExp(`must not carry ${k}`),
      `${k} must be refused`,
    );
  }
});

test('claude-plan.lockdown: LN-22 attachments are off and slash commands are switched off', () => {
  const o = lockdown(spec(), base);
  assert.equal(
    o.env['CLAUDE_CODE_DISABLE_ATTACHMENTS'],
    '1',
    'the program does not expand an `@path` the owner (or a tool answer) names into a file read',
  );
  assert.deepEqual(
    o.extraArgs,
    { 'disable-slash-commands': null },
    'the program runs no `/command` it finds in a message',
  );
});

test('claude-plan.lockdown: the executable is passed only when given', () => {
  assert.equal(lockdown(spec(), base).pathToClaudeCodeExecutable, undefined);
  assert.equal(
    lockdown(spec(), { ...base, executable: '/opt/claude' }).pathToClaudeCodeExecutable,
    '/opt/claude',
  );
});
