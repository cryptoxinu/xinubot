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
import { wholeAddress } from '../../src/mcp/address.ts';
import { KNOWN_KEY as SECRET, isSecret } from '../support/real-redactor.ts';

const folder = { folderId: 'fld_1', relPath: 'servers/tasks' };
const o = { isSecret, folder };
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

test('config.shape: a secret among the arguments is refused', () => {
  refused(local({ args: ['server.js', '--api-key', 'abcdef'] }));
  refused(local({ args: ['server.js', '--token=abcdef'] }));
  refused(local({ args: ['server.js', SECRET] }));
  // The name of a file is no secret.
  readConfig(local({ args: ['server.js', '--key-file', './keys/a.pem'] }), o);
});

const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const at = (url: string) => {
  const [read] = readConfig(remote({ url: `https://mcp.example.com${url}` }), o);
  const d = read?.definition as RemoteServer;
  assert.deepEqual(
    read?.asks,
    (d.urlSecretKeys ?? []).map((name) => `url.${name}`),
  );
  return { read, d, shown: d.url.replace('https://mcp.example.com', '') };
};

test('config.shape: a secret in an address leaves it, and stands there by a name', () => {
  for (const [url, shown] of [
    [`/mcp/${uuid}/sse`, '/mcp/<key>/sse'],
    ['/u/a1b2c3a1b2c3a1b2c3/mcp', '/u/<key>/mcp'],
    ['/mcp/abcdefghijklmnopqrstuvwx/sse', '/mcp/<key>/sse'],
    [`/mcp?x=${SECRET}`, '/mcp?x=<x>'],
    ['/mcp?team=blue&api_key=ab%2Fcd', '/mcp?team=blue&api_key=<api_key>'],
    [`/${uuid}/${uuid}?key=abc`, '/<key>/<key-2>?key=<key-3>'],
    ['/mcp;token=abc/sse', '/mcp;token=<token>/sse'],
    // The key itself in the place of a name.
    ['/mcp?a1b2c3a1b2c3a1b2c3', '/mcp?<key>'],
    ['/mcp?x=1&abcdefghijklmnopqrstuvwx', '/mcp?x=1&<key>'],
    ['/mcp?a1b2c3a1b2c3a1b2c3=', '/mcp?<key>='],
    // Its name says it, however short it is, and else its form.
    ['/mcp?code=a1&sig=b2;pw=c3&auth=d4&k=e5', '/mcp?code=<code>&sig=<sig>;pw=<pw>&auth=<auth>&k=<k>'],
    ['/mcp?project_ref=abcdefghijklmnopqrst&read_only=true', '/mcp?project_ref=<project_ref>&read_only=true'],
    ['/mcp?p=ab12-cd34-ef56-gh78', '/mcp?p=<p>'],
    ['/mcp?password=my%20pass%2541', '/mcp?password=<password>'],
  ] as const) {
    const { read, d, shown: is } = at(url);
    assert.equal(is, shown);
    // Nothing of a value is in what is kept, and with the values it is the same address again.
    const { pasted = {} } = read ?? {};
    assert.deepEqual(Object.keys(pasted).sort(), read?.asks);
    assert.equal(
      wholeAddress(d, (name) => pasted[`url.${name}`] ?? ''),
      `https://mcp.example.com${url}`,
    );
  }
  // Somebody copied it from where it is shown.
  assert.deepEqual([at('/mcp/<key>/sse').shown, at('/mcp/<key>/sse').read?.pasted], ['/mcp/<key>/sse', {}]);
  // What is no secret stays, and nothing new is in the definition.
  for (const url of [
    ...['/a/b?team=1', '/v1/2026-01-01/mcp', '/getMyPersonalTasksServer', '/mcp?key=', '/mcp?debug'],
    ...[
      '/mcp?features=docs,database&v=2026-01-01',
      '/mcp?region=eu-west-1&q=my+team',
      '/mcp?name=Z%C3%BCrich',
    ],
  ]) {
    const { d, shown, read } = at(url);
    assert.equal(shown, url);
    assert.deepEqual([read?.asks, read?.pasted, 'urlSecretKeys' in d], [[], {}, false]);
  }
  // A value leads to no other place than the one that was signed.
  const { d } = at('/a/<key>/mcp');
  for (const value of ['..', '%2e%2e', '', 'a\nb', 'a%0ab', 'x'.repeat(1025)])
    assert.equal(
      wholeAddress(d, () => value),
      null,
      value,
    );
  assert.equal(
    wholeAddress(d, () => 'x/../../admin?y=1#z'),
    'https://mcp.example.com/a/x%2F..%2F..%2Fadmin%3Fy%3D1%23z/mcp',
  );
});

test('config.shape: a short part of the path that mixes letters and digits is measured like one of the query', () => {
  for (const [url, shown] of [
    ['/s/a1b2c3d4e5f6/mcp', '/s/<key>/mcp'],
    ['/s/AbCdEfGhIjKl/mcp', '/s/<key>/mcp'],
    ['/mcp/token=abc123/x', '/mcp/token=<token>/x'],
  ] as const)
    assert.equal(at(url).shown, shown);
  for (const url of ['/v1beta1/mcp', '/myMcpServer/oauth2', '/eu-west-1/lang=en/mcp', '/teams/1234/tasks'])
    assert.equal(at(url).shown, url);
});

test('config.shape: a path in a folder that the owner has opened is no key, whatever its folders are called', () => {
  const root = '/private/var/folders/xx/a1b2c3a1b2c3a1b2c3/T/notes';
  const isOpen = (value: string): boolean => value === root || value.startsWith(`${root}/`);
  const read = (more: JsonObject, w = {}) => readConfig(local(more), { ...o, isOpen, ...w })[0];
  const env = { NOTES: root, STORE: `${root}/a.db` };
  assert.deepEqual([read({ env })?.asks, (read({ env })?.definition as LocalServer).env], [[], env]);
  // Its name says secret, the redactor knows it, or it lies elsewhere: then it is asked for.
  const others = { MY_KEY: root, KNOWN: `${root}/${SECRET}`, ELSEWHERE: root.replace('notes', 'more') };
  assert.deepEqual(read({ env: others })?.asks, ['env.ELSEWHERE', 'env.KNOWN', 'env.MY_KEY']);
  // A long path after a switch that speaks of a key names its file.
  assert.ok(read({ args: ['server.js', '--key-file', `${root}/deep/down/in/it/a.pem`] }));
  assert.throws(() =>
    read({ args: ['server.js', '--key-file', root.replace('notes', 'more/deep/down/in/it/a.pem')] }),
  );
});

test('config.shape: an address without its key says nothing that the redactor would take for one', () => {
  const names = ['api_key', 'apikey', 'apiKey', 'tavilyApiKey', 'access_token', 'secret', 'password'];
  const more = ['key', 'token', 'exaApiKey', 'auth', 'k', 'client_secret', 'X-Api-Key', 'jwt', 'session_id'];
  for (const name of [...names, ...more])
    for (const value of ['tvly-dev-a1b2c3a1b2c3', 'abcd', uuid, SECRET])
      for (const behind of ['', '&team=blue', '&x=1&token=abcdefgh']) {
        const { d } = at(`/mcp?${name}=${value}${behind}`);
        assert.ok(d.url.startsWith(`https://mcp.example.com/mcp?${name}=<${name}>`), d.url);
        for (const text of [d.url, `Address: ${d.url}`, JSON.stringify(d)])
          assert.equal(isSecret(text), false, text);
      }
  refused(
    remote({ url: `https://${SECRET.replace('_', '-')}.example.com/mcp`.replace('ghp-', 'sk-ant-api03-') }),
  );
});

test('config.shape: a value that looks like a key is asked for, whatever its name says', () => {
  const key = 'a1b2c3a1b2c3a1b2c3';
  const [here] = readConfig(local({ env: { NOTION: key, STORE: './store/tasks.json' } }), o);
  assert.deepEqual([here?.asks, JSON.stringify(here).includes(key)], [['env.NOTION'], false]);
  const [web] = readConfig(remote({ headers: { 'X-Team': key, 'X-Version': '2025-11-25' } }), o);
  assert.deepEqual([web?.asks, JSON.stringify(web).includes(key)], [['headers.X-Team'], false]);
  assert.deepEqual((web?.definition as RemoteServer).headers, { 'X-Version': '2025-11-25' });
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
