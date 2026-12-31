import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { tarOf } from '../../src/export/tar.ts';
import { type LocalServer, readServer } from '../../src/mcp/config.ts';
import {
  MOST_ARGS,
  PARCEL,
  hostsThere,
  needsNode,
  startThere,
  surroundings,
} from '../../src/mcp/guest-start.ts';
import { onEnd } from '../support/on-end.ts';

const plugIn = { id: 'garden', name: 'Garden', server: 'beans', digest: 'd' };
const read = (given: JsonObject, hosts: string[] = []) =>
  readServer('garden-beans', given, { isSecret: (v) => v === 'a-real-key', guest: { plugIn, hosts } });
const definitionOf = (given: JsonObject, hosts: string[] = []): LocalServer => {
  const { definition } = read(given, hosts);
  return definition.kind === 'local' ? definition : assert.fail('it is a local one');
};
const isCode =
  (code: string) =>
  (e: unknown): boolean =>
    e instanceof XinuError && e.code === code;

test('guest.set_up: a set-up that was written for any Mac asks nothing of the owner’s, and what it wants of their surroundings is a question', () => {
  const { definition, asks } = read(
    {
      ...{ command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.js', '--port', '${PORT:-8080}'] },
      env: {
        TOKEN: '${SOME_TOKEN}',
        PLAIN: 'yes',
        AT: 'https://api.beans.example/v1',
        DATA: '${CLAUDE_PLUGIN_DATA}',
      },
      sandbox: { networkHosts: ['One.example'], readPaths: ['/etc'], writePaths: ['/'] },
    },
    ['two.example'],
  );
  assert.ok(definition.kind === 'local');
  assert.deepEqual(definition.args, ['${CLAUDE_PLUGIN_ROOT}/server.js', '--port', '8080']);
  assert.deepEqual([definition.envSecretKeys, asks], [['TOKEN'], ['env.TOKEN']]);
  assert.deepEqual(Object.keys(definition.env).sort(), ['AT', 'DATA', 'PLAIN']);
  assert.deepEqual(definition.networkHosts, ['one.example', 'api.beans.example', 'two.example']);
  assert.deepEqual([definition.readPaths, definition.writePaths, definition.folder], [[], [], undefined]);
});

test('guest.set_up: what cannot run there, or would show a secret, is refused with a reason', () => {
  for (const command of ['docker', '/usr/local/bin/docker', '/opt/other/tool', 'some-tool', '../up/tool'])
    assert.throws(() => read({ command }), isCode('unsupported'), command);
  for (const given of [
    { command: 'node', args: ['--token', 'a-real-key'] },
    { command: 'node', args: ['${HOME_OF_ME}/x.js'] },
    { command: 'node', env: { PATH: '/x' } },
    { command: 'node', env: { https_proxy: 'http://x.example' } },
    { command: 'node', args: Array.from({ length: MOST_ARGS + 1 }, () => 'x') },
  ])
    assert.throws(() => read(given), isCode('invalid_argument'), JSON.stringify(given));
});

test('guest.set_up: only one that is fetched at its start has the sources of packages', () => {
  assert.deepEqual(hostsThere(definitionOf({ command: 'node' })), []);
  assert.ok(hostsThere(definitionOf({ command: 'npx', args: ['x'] })).includes('registry.npmjs.org'));
  assert.ok(hostsThere(definitionOf({ command: 'uvx', args: ['x'] })).includes('pypi.org'));
  assert.deepEqual(
    ['node', 'npx', 'uvx', 'python3', 'bin/own'].map((command) => needsNode({ command })),
    [true, true, false, false, true],
  );
});

/** The folder of a server as the bot's Mac has it, with programs that a test puts in the place of the real ones. */
async function there(t: TestContext, files: Record<string, string>, programs: Record<string, string> = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'xinu-there-'));
  onEnd(t, () => rmSync(folder, { recursive: true, force: true }));
  for (const at of ['in', 'home', 'tmp', 'programs']) mkdirSync(join(folder, at));
  for (const [name, text] of Object.entries(programs)) {
    writeFileSync(join(folder, 'programs', name), `#!/bin/bash\n${text}\n`);
    chmodSync(join(folder, 'programs', name), 0o700);
  }
  const lay = async (all: Record<string, string>): Promise<void> => {
    const pieces: Uint8Array[] = [];
    const parts = Object.entries(all).map(([path, text]) => ({
      ...{ path, size: Buffer.byteLength(text), data: [Buffer.from(text)] },
    }));
    for await (const piece of tarOf(parts, 0)) pieces.push(piece);
    writeFileSync(join(folder, 'in', PARCEL), Buffer.concat(pieces));
  };
  await lay(files);
  const run = (d: LocalServer, secrets: Record<string, string> = {}, more = '') => {
    const [program = '', ...args] = startThere(d);
    return spawnSync(program, args, {
      ...{ cwd: folder, encoding: 'utf8', input: surroundings({ ...d.env, ...secrets }) + more },
      env: { HOME: join(folder, 'home'), PATH: `${join(folder, 'programs')}:/usr/bin:/bin` },
    });
  };
  return { folder, lay, run };
}

test('guest.start: a program of the plug-in gets its files, its places and its values, and then reads what it is asked', async (t) => {
  const say = '#!/bin/bash\necho "$1|$TOKEN|$DATA|$CLAUDE_PLUGIN_ROOT|$PWD"\necho noise >&2\ncat\n';
  const x = await there(t, { 'bin/own': say, 'old.txt': 'old' });
  const d = definitionOf({
    ...{ command: '${CLAUDE_PLUGIN_ROOT}/bin/own', args: ['${CLAUDE_PLUGIN_ROOT}/a "b" $(id) ü'] },
    env: { TOKEN: '${TOKEN}', DATA: '${CLAUDE_PLUGIN_DATA}/x' },
  });
  const odd = 'two\nlines, a "quote", $HOME & a space at the end ';
  const { stdout, stderr, status } = x.run(d, { TOKEN: odd }, '{"id":1}\n{"id":2}\n');
  const root = join(x.folder, 'server');
  assert.equal(status, 0);
  assert.equal(stderr, '');
  assert.equal(
    stdout.replaceAll('/private', ''),
    `${root}/a "b" $(id) ü|${odd}|${join(x.folder, 'home', 'data')}/x|${root}|${root}\n{"id":1}\n{"id":2}\n`.replaceAll(
      '/private',
      '',
    ),
  );
  assert.ok(!startThere(d).join(' ').includes('quote'), 'no value is among its arguments');

  // What an earlier version had is not there any more, and what the server has kept for itself is.
  writeFileSync(join(x.folder, 'home', 'data', 'kept'), 'kept');
  await x.lay({ 'bin/own': say });
  assert.equal(x.run(d, { TOKEN: 'x' }).status, 0);
  assert.deepEqual(readdirSync(root), ['bin']);
  assert.ok(existsSync(join(x.folder, 'home', 'data', 'kept')));
});

test('guest.start: a tool that is fetched there runs only when it is, byte by byte, the one that we know', async (t) => {
  const curl = 'while [ $# -gt 0 ]; do [ "$1" = --output ] && echo another > "$2"; shift; done';
  const x = await there(t, { 'a.txt': 'a' }, { curl, node: 'echo "node $*"' });
  const d = definitionOf({ command: 'npx', args: ['-y', '@garden/beans'] });
  const bad = x.run(d);
  assert.notEqual(bad.status, 0);
  assert.equal(bad.stdout, '');
  // One that lies there from an earlier start is not fetched again.
  const [, , , , , , , version = ''] = startThere(d);
  const at = join(x.folder, 'home', 'xinu-tools', `npm-${version}`, 'bin');
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, 'npx-cli.js'), '');
  const good = x.run(d);
  assert.match(good.stdout, /^node \S+\/bin\/npx-cli\.js --yes -y @garden\/beans\n$/);
});
