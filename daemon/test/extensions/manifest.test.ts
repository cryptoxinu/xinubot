import assert from 'node:assert/strict';
import { test } from 'node:test';
import { insideOf, layoutOf, readManifest } from '../../src/mcp/extensions/manifest.ts';
import { commandSkill } from '../../src/mcp/extensions/skills.ts';
import { line } from '../../src/mcp/extensions/types.ts';
import { readSkill } from '../../src/skills/folder.ts';
import { type Tree, newFolder, put } from './support.ts';

const none = { path: null, said: {} };

test('manifest.order: the first manifest counts, and none works too', async (t) => {
  const all: Tree = {
    'plugin.json': '{"name":"first"}',
    '.claude-plugin/plugin.json': '{"name":"second"}',
    '.cursor-plugin/plugin.json': '{"name":"third"}',
  };
  const names: unknown[] = [];
  for (let n = 0; n <= 3; n++) {
    const root = newFolder(t);
    const files = Object.fromEntries(Object.entries(all).slice(n));
    put(root, files);
    names.push((await readManifest(root, (p) => files[p] !== undefined)).said['name']);
  }
  assert.deepEqual(names, ['first', 'second', 'third', undefined]);
  // A broken first one is not passed over for the next: they could say different things.
  const root = newFolder(t);
  put(root, { ...all, 'plugin.json': '{' });
  await assert.rejects(
    readManifest(root, () => true),
    /plugin\.json is no JSON/,
  );
});

test('manifest.order: the usual folders, those that a manifest names, and a folder that is one skill', () => {
  const paths = [
    ...['skills/a/SKILL.md', 'skills/a/more/SKILL.md', 'skills/b/notes.md', 'other/c/SKILL.md'],
    ...['commands/go.md', 'commands/deep/on.md', 'agents/x.md', 'hooks/pre.sh', '.mcp.json', 'README.md'],
  ];
  const usual = layoutOf(paths, none);
  assert.deepEqual(usual.skills, ['skills/a']);
  assert.deepEqual(usual.commands, ['commands/go.md', 'commands/deep/on.md']);
  assert.deepEqual(
    [usual.hooks, usual.agents, usual.servers, usual.skipped],
    [['hooks/pre.sh'], ['agents/x.md'], ['.mcp.json'], []],
  );

  const said = {
    ...{ skills: ['./other/', '../../away'], commands: './commands/go.md', mcpServers: '/etc/servers.json' },
    hooks: { SessionStart: [] },
  };
  const own = layoutOf([...paths, 'plugin.json'], { path: 'plugin.json', said });
  assert.deepEqual([own.skills, own.commands, own.servers], [['other/c'], ['commands/go.md'], []]);
  assert.deepEqual(own.hooks, ['plugin.json', 'hooks/pre.sh']);
  assert.deepEqual(
    own.skipped.map((s) => s.path),
    ['../../away', '/etc/servers.json'],
  );
  assert.deepEqual(layoutOf(['SKILL.md', 'notes.md'], none).skills, ['']);
  for (const bad of ['..', 'a/../b', '/a', 'a\\b', 'a//b', 'a\nb']) assert.equal(insideOf(bad), null, bad);
  assert.equal(insideOf('./a/b/'), 'a/b');
});

test('a command becomes a skill that only the owner starts, whatever its first lines hold', () => {
  const told = '---\ndescription: "Ends: here\\n---\\nname: other"\nallowed-tools: Bash\n---\nGo on.\n';
  const { files, hasHooks } = commandSkill('commands/Git/Commit it.md', told);
  const text = Buffer.from(files.get('SKILL.md') ?? []).toString();
  const read = readSkill(text);
  assert.deepEqual(
    [read.name, read.onlyByName, read.body, hasHooks],
    ['git-commit-it', true, 'Go on.', false],
  );
  assert.equal(read.declaredTools.length, 0);
  assert.equal(
    readSkill(Buffer.from(commandSkill('go.md', 'Plain.').files.get('SKILL.md') ?? []).toString()).name,
    'go',
  );
  assert.throws(() => commandSkill('commands/ß.md', 'x'), /gives no name/);
});

test('trust.itemised: words of an author are one line, cut, and show what nobody would see', () => {
  const same = (text: string): string => text;
  assert.equal(line(same, 'one\n  - two\u2028three'), 'one - two<U+2028>three');
  assert.equal(line(same, 'a\u202Eb\u200Bc'), 'a<U+202E>b<U+200B>c');
  assert.equal([...line(same, '🌱'.repeat(500))].length, 200);
  assert.equal(line(same, { no: 'text' }), '');
  assert.equal(
    line((x) => x.replaceAll('secret', '***'), 'a secret'),
    'a ***',
  );
});
