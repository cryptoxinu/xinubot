import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  HOSTS,
  OFF,
  argumentsOf,
  environmentOf,
  settingsFile,
  threadOf,
  wrongThread,
} from '../../../src/runtime/codex-plan/settings.ts';

const TOOL = { name: 'desk', description: 'Looks at the desk.', inputSchema: { type: 'object' } };

// The whole text, so that nobody loosens a line of it without this test saying so.
test('codex.settings: the file switches every way of its own off, and is the same for every start', () => {
  assert.equal(
    settingsFile(),
    `model_provider = "openai"
approval_policy = "never"
sandbox_mode = "read-only"
web_search = "disabled"
check_for_update_on_startup = false
forced_login_method = "chatgpt"
cli_auth_credentials_store = "file"
project_doc_max_bytes = 0

[history]
persistence = "none"

[analytics]
enabled = false

[feedback]
enabled = false

[otel]
exporter = "none"
trace_exporter = "none"
metrics_exporter = "none"
log_user_prompt = false

[agents]
enabled = false

[skills.bundled]
enabled = false

[features]
${OFF.map((name) => `${name} = false`).join('\n')}
`,
  );
  for (const name of ['shell_tool', 'unified_exec', 'apps', 'plugins', 'multi_agent', 'browser_use'])
    assert.ok(OFF.includes(name), name);
  for (const name of ['computer_use', 'image_generation', 'daemon_updates', 'in_app_updates', 'hooks'])
    assert.ok(OFF.includes(name), name);
});

test('codex.environment: it is made of constants, with no key and nothing of the daemon', () => {
  const env = environmentOf({ home: '/job/home', login: '/logins/one' });
  assert.deepEqual(Object.keys(env).sort(), [
    ...['CODEX_HOME', 'HOME', 'LANG', 'PATH', 'RUST_LOG', 'SSL_CERT_FILE', 'TERM', 'TMPDIR'],
  ]);
  assert.equal(env['CODEX_HOME'], '/logins/one');
  assert.equal(env['HOME'], '/job/home');
  // Its log says one thing that it says nowhere else, at a sign-out alone.
  assert.equal(env['RUST_LOG'], 'off');
  const farewell = environmentOf({ home: '/job/home', login: '/logins/one', isFarewell: true });
  assert.deepEqual(farewell, { ...env, RUST_LOG: 'codex_login::auth::manager=warn' });
  assert.deepEqual(HOSTS, ['chatgpt.com', 'auth.openai.com']);
});

test('codex.arguments: what it writes goes into its job, and a setting that it does not know stops it', () => {
  assert.deepEqual(argumentsOf({ state: '/job/state', check: null }), [
    ...['app-server', '--strict-config'],
    ...['-c', 'sqlite_home="/job/state"', '-c', 'log_dir="/job/state"'],
  ]);
  const checked = argumentsOf({ state: '/s', check: 'http://127.0.0.1:1/k/v1' }).join(' ');
  assert.match(checked, /model_providers\.xinu_check\.base_url="http:\/\/127\.0\.0\.1:1\/k\/v1"/);
  assert.match(checked, /model_providers\.xinu_check\.requires_openai_auth=false/);
});

test('codex.thread: it is asked for our tools alone, leaves no file and has no place to work in', () => {
  const p = threadOf({ model: 'm', provider: 'openai', cwd: '/w', instructions: 'Be kind.', tools: [TOOL] });
  assert.equal(p['isolatedDynamicTools'], true);
  assert.equal(p['ephemeral'], true);
  assert.deepEqual(p['environments'], []);
  assert.equal(p['approvalPolicy'], 'never');
  assert.equal(p['sandbox'], 'read-only');
  assert.equal(p['baseInstructions'], 'Be kind.');
  assert.equal(typeof p['developerInstructions'], 'string');
  assert.deepEqual(p['dynamicTools'], [{ type: 'function', ...TOOL }]);
});

test('codex.thread_answer: each promise that is missing or another is named', () => {
  const good = {
    ...{ isolatedDynamicTools: true, modelProvider: 'openai', model: 'm', approvalPolicy: 'never' },
    instructionSources: [],
  };
  const want = { model: 'm', provider: 'openai' };
  assert.equal(wrongThread(good, want), null);
  const bad: [object, RegExp][] = [
    [{ isolatedDynamicTools: false }, /only our tools/],
    [{ isolatedDynamicTools: undefined }, /only our tools/],
    [{ modelProvider: 'other' }, /another provider/],
    [{ model: 'n' }, /chose n/],
    [{ approvalPolicy: 'on-request' }, /ask for leave/],
    [{ instructionSources: ['/AGENTS.md'] }, /from a file/],
    [{ instructionSources: undefined }, /from a file/],
  ];
  for (const [change, why] of bad) assert.match(wrongThread({ ...good, ...change }, want) ?? '', why);
});
