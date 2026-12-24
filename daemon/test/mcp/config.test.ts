import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import {
  type LocalServer,
  type RemoteServer,
  definitionDigest,
  readConfig,
  slugOf,
} from '../../src/mcp/config.ts';

const folder = { folderId: 'fld_1', relPath: 'servers/tasks' };
/** Stands in for the redactor: whatever begins like this looks like a key. */
const SECRET = 'canary-canary-canary';
const o = { isSecret: (v: string) => v.includes(SECRET), folder };
const local = (more: JsonObject = {}) => ({
  mcpServers: { Tasks: { command: 'node', args: ['server.js'], ...more } },
});
const remote = (more: JsonObject = {}) => ({
  mcpServers: { tasks: { url: 'https://mcp.example.com/mcp', ...more } },
});
const refused = (given: Json, code = 'invalid_argument', more = {}) =>
  assert.throws(
    () => readConfig(given, { ...o, ...more }),
    (e) => e instanceof XinuError && e.code === code,
    JSON.stringify(given),
  );

test('config.shape: a common local config is read, and starts with nothing open', () => {
  const [read] = readConfig(local({ env: { MODE: 'fast' }, enabled: true }), o);
  assert.equal(read?.name, 'tasks');
  const d = read?.definition as LocalServer;
  assert.deepEqual([d.kind, d.command, d.args, d.env], ['local', 'node', ['server.js'], { MODE: 'fast' }]);
  assert.deepEqual([d.networkHosts, d.readPaths, d.writePaths, d.folder], [[], [], [], folder]);
  assert.deepEqual([d.startupTimeoutSec, d.toolTimeoutSec], [20, 60]);
  assert.equal('enabled' in d, false);
});

test('config.shape: a literal secret is never kept, whatever gives it away', () => {
  const env = { API_TOKEN: 'plain-looking', PLAIN: SECRET, MODE: 'fast' };
  const [read] = readConfig(local({ env }), o);
  assert.deepEqual(read?.asks, ['env.API_TOKEN', 'env.PLAIN']);
  assert.equal(JSON.stringify(read).includes(SECRET), false);
  assert.equal(JSON.stringify(read).includes('plain-looking'), false);
  assert.deepEqual((read?.definition as LocalServer).env, { MODE: 'fast' });

  const [web] = readConfig(remote({ headers: { Authorization: `Bearer ${SECRET}`, 'X-Team': 'blue' } }), o);
  assert.deepEqual(web?.asks, ['headers.Authorization']);
  assert.equal(JSON.stringify(web).includes(SECRET), false);
  assert.deepEqual((web?.definition as RemoteServer).headers, { 'X-Team': 'blue' });
});

test('config.shape: a secret among the arguments or in the address is refused', () => {
  refused(local({ args: ['server.js', '--api-key', 'abcdef'] }));
  refused(local({ args: ['server.js', '--token=abcdef'] }));
  refused(local({ args: ['server.js', SECRET] }));
  refused(remote({ url: `https://mcp.example.com/mcp?x=${SECRET}` }));
  refused(remote({ url: 'https://mcp.example.com/mcp?api_key=abcdef' }));
  // The name of a file is no secret.
  readConfig(local({ args: ['server.js', '--key-file', './keys/a.pem'] }), o);
});

test('config.shape: variables are put in, a missing one is an error, a secret one becomes a question', () => {
  const more = { variables: { REGION: 'eu' }, secrets: ['PASS'] };
  const [read] = readConfig(local({ env: { WHERE: '${REGION}-1', LOGIN: '${PASS}' } }), { ...o, ...more });
  assert.deepEqual((read?.definition as LocalServer).env, { WHERE: 'eu-1' });
  assert.deepEqual(read?.asks, ['env.LOGIN']);
  refused(local({ env: { WHERE: '${NOWHERE}' } }), 'invalid_argument', more);
  refused(local({ env: { WHERE: '${toString}' } }), 'invalid_argument', more);
  refused(local({ args: ['${PASS}'] }), 'invalid_argument', more);
});

test('config.shape: only a file of the folder, node or python3 can be the program', () => {
  for (const command of ['npx', 'uvx', 'pipx', 'bunx', 'docker', 'bash', '/bin/sh', 'NPX', 'npx.cmd'])
    refused(local({ command }));
  for (const command of ['/usr/bin/ruby', '../server', 'bin/../../server', './', 'a\\b', 'a//b'])
    refused(local({ command }));
  readConfig(local({ command: './bin/server' }), o);
  readConfig(local({ command: 'python3', args: ['-m', 'server'] }), o);
  refused(local(), 'invalid_argument', { folder: undefined });
});

test('config.shape: hosts are full names, places stay inside, limits hold', () => {
  for (const host of [
    '*',
    '*.example.com',
    '127.0.0.1',
    '::1',
    'localhost',
    'example.com:443',
    'exa mple.com',
  ])
    refused(local({ sandbox: { networkHosts: [host] } }));
  const sandbox = { networkHosts: ['API.example.com', 'api.example.com'], readPaths: [folder] };
  const [read] = readConfig(local({ sandbox }), o);
  assert.deepEqual((read?.definition as LocalServer).networkHosts, ['api.example.com']);
  refused(local({ sandbox: { writePaths: [{ folderId: 'fld_1', relPath: '../else' }] } }));
  refused(local({ sandbox: { readPaths: ['/etc'] } }));
  refused(local({ startupTimeoutSec: 121 }));
  refused(local({ toolTimeoutSec: 601 }));
  refused(local({ toolTimeoutSec: 0 }));
  readConfig(local({ startupTimeoutSec: 120, toolTimeoutSec: 600 }), o);
});

test('config.shape: a remote server is one https address over Streamable HTTP', () => {
  for (const url of [
    'http://mcp.example.com/',
    'https://me:pw@mcp.example.com/',
    'file:///etc/hosts',
    'mcp',
    7,
  ])
    refused(remote({ url }));
  refused(remote({ type: 'sse' }), 'unsupported');
  const [read] = readConfig(remote({ type: 'http', url: 'https://mcp.example.com/a/b?team=1#x' }), o);
  assert.equal((read?.definition as RemoteServer).url, 'https://mcp.example.com/a/b?team=1');
  refused(remote({ oauth: { issuer: 'http://login.example.com' } }));
  refused(remote({ command: 'node' }));
  for (const given of [null, [], {}, { mcpServers: {} }, { mcpServers: [] }, { mcpServers: { a: 1 } }])
    refused(given);
});

test('config.shape: the name of a server becomes an id, and the digest covers the whole definition', () => {
  assert.equal(slugOf('Tasks', 'Studio Zürich'), 'tasks-studio-zurich');
  assert.equal(slugOf('a'.repeat(80)).length, 64);
  assert.throws(() => slugOf('…'));
  refused({ mcpServers: { 'A b': { url: 'https://a.example' }, 'a-b': { url: 'https://b.example' } } });
  const digest = (more: JsonObject) => {
    const [read] = readConfig(local(more), o);
    assert.ok(read);
    return definitionDigest(read.definition);
  };
  assert.equal(digest({}), digest({}));
  assert.notEqual(digest({}), digest({ args: ['other.js'] }));
  assert.notEqual(digest({}), digest({ sandbox: { networkHosts: ['a.example.com'] } }));
});

test('env.refused: every name of rule 6, in any case, whether as a value or as a secret', () => {
  const names = [
    ...['PATH', 'HOME', 'SHELL', 'NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS'],
    ...['NODE_TLS_REJECT_UNAUTHORIZED', 'PYTHONPATH', 'PYTHONHOME', 'PYTHONSTARTUP', 'RUBYOPT', 'PERL5OPT'],
    ...['JAVA_TOOL_OPTIONS', 'BASH_ENV', 'ENV', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE'],
    ...['CURL_CA_BUNDLE', 'GIT_SSH_COMMAND', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'DYLD_INSERT_LIBRARIES'],
    ...['LD_PRELOAD', 'npm_config_registry', 'PIP_INDEX_URL', 'UV_INDEX'],
  ];
  const mixed = (n: string) =>
    [...n].map((c, i) => (i % 2 === 0 ? c.toLowerCase() : c.toUpperCase())).join('');
  for (const name of names.flatMap((n) => [n, n.toLowerCase(), n.toUpperCase(), mixed(n)])) {
    refused(local({ env: { [name]: 'x' } }));
    refused(local({ envSecretKeys: [name] }));
  }
  for (const name of ['', 'A=B', 'A B', '1A', 'Ä']) refused(local({ env: { [name]: 'x' } }));
  readConfig(local({ env: { PATHWAY: 'x', MY_ENV: 'x', ENVIRONMENT: 'x' } }), o);
});

test('env.refused: headers of the connection and of the protocol', () => {
  const names = [
    ...['Host', 'Cookie', 'Proxy-Authorization', 'Content-Length', 'Transfer-Encoding', 'Connection'],
    ...['Mcp-Method', 'MCP-Protocol-Version', 'Accept'],
  ];
  for (const name of names.flatMap((n) => [n, n.toLowerCase(), n.toUpperCase()])) {
    refused(remote({ headers: { [name]: 'x' } }));
    refused(remote({ headerSecretKeys: [name] }));
  }
  refused(remote({ headers: { 'X-A': 'x\r\nHost: b' } }));
  refused(remote({ headers: { 'X-A': 'ä' } }));
  refused(remote({ headers: { 'X-A': '1', 'x-a': '2' } }));
});
