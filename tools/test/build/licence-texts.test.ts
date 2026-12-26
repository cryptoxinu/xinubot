import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { buildBundles } from '../../src/build.ts';
import { licenceTexts } from '../../src/licence-texts.ts';
import { scratchDir } from '../helpers.ts';

test('build: a release carries the licence text of every package in it, once', async (t) => {
  const outDir = scratchDir(t);
  await buildBundles({ kind: 'release', outDir });
  const page = readFileSync(join(outDir, 'licences/packages.txt'), 'utf8');
  const all = [...page.matchAll(/^((@?[\w./-]+)@\d[\w.+-]*)\n-{80}$/gm)];
  const names = all.map((m) => m[2] ?? '');
  for (const name of [
    'ws',
    'yaml',
    'pdfjs-dist',
    '@cantoo/pdf-lib',
    '@pdf-lib/fontkit',
    'web-tree-sitter',
    'tree-sitter-bash',
    '@ai-sdk/provider-utils',
  ])
    assert.ok(names.includes(name), `${name} is not in: ${names.join(', ')}`);
  // Two versions of one package may both be in it, each once.
  assert.equal(new Set(all.map((m) => m[1])).size, all.length);
});

test('build: a package without a licence text stops it', (t) => {
  const root = scratchDir(t);
  const file = (path: string, text: string): string => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    return join(root, path);
  };
  const [own, bare] = ['node_modules/@a/own', 'node_modules/bare'];
  file(`${own}/package.json`, '{"name":"@a/own","version":"1.0.0"}');
  file(`${own}/LICENSE.md`, 'Do as you like.');
  file(`${bare}/package.json`, '{"name":"bare","version":"2.0.0"}');
  const [ours, one, two, none] = [
    file('src/main.ts', ''),
    file(`${own}/index.js`, ''),
    file(`${own}/lib/more.js`, ''),
    file(`${bare}/index.js`, ''),
  ];
  assert.equal(licenceTexts([ours, one, two]), `@a/own@1.0.0\n${'-'.repeat(80)}\n\nDo as you like.\n`);
  assert.throws(() => licenceTexts([none]), /bare@2\.0\.0 has no licence text/);
});
