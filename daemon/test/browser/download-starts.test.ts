import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { kindOf } from '../../src/browser/files.ts';
import { writeZip } from '../../src/documents/patch/zip.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { putDownload } from '../../src/tools/browser/browser-tool.ts';
import type { Called } from '../../src/tools/types.ts';
import { partsOf } from '../documents/support/signed-office.ts';
import { words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { type Full, alone, full, isAsked, rules } from '../support/full-files.ts';
import { isFree } from '../support/papers.ts';

const LABELS = { spaces: [], private: false, untrusted: true, privateSources: [] };

/** A file that the browser saved for this run, put into its workspace as the tool does. Gives its path in there. */
async function saved(x: Full, w: AtWork, name: string, text: string): Promise<string> {
  const data = Buffer.from(text);
  kindOf(name, data);
  const quarantine = join(x.p.f.dir.root, 'quarantine');
  mkdirSync(quarantine, { recursive: true });
  const file = join(quarantine, `${w.run.id}-saved`);
  writeFileSync(file, data);
  const workspace = x.p.port('workspace');
  await workspace.open(w.run.id);
  return putDownload(workspace, w.run.id, { path: file, name, sha256: sha256(data) }, LABELS);
}
/** The bot takes a saved file out of its workspace to this place in the folder of the owner. */
const taken = async (x: Full, w: AtWork, name: string, to: string, text: string): Promise<Called> =>
  x.call(w, 'files_write', { op: 'move', from: await saved(x, w, name, text), to: x.path(to) });

/** The name at the site, and the place that makes something of it. */
const STARTS = [
  ['hook.txt', '.git/hooks/pre-commit'],
  ['tasks.json', '.vscode/tasks.json'],
  ['notes.txt', 'go.command'],
  ['settings.xml', 'LaunchAgents/a.plist'],
  ['hooks.yaml', 'lefthook.yml'],
  // Somebody has to run these, and a stranger wrote them.
  ['package.json', 'package.json'],
  ['notes.txt', 'Makefile'],
  ['notes.txt', 'run.sh'],
] as const;

test('files.starts: what the browser saved asks each time before it stands where something runs it', async (t) => {
  for (const [name, isOn, mode] of [
    ['with full access', true, 'ask'],
    ['with everything on and a permission for the folder', true, 'run_everything'],
    ['without full access, with that permission', false, 'run_everything'],
  ] as const)
    await t.test(name, async (t) => {
      const x = await full(t, isOn);
      if (mode === 'run_everything') {
        const subject = { kind: 'folder', folderId: x.folderId } as const;
        x.p.grant({ tool: 'files_write', operation: 'move', subject, scope: 'standing' });
      }
      for (const [from, to] of STARTS) {
        const w = await x.p.atWork({ mode });
        const c = await taken(x, w, from, to, '{"a": 1}');
        await w.end();
        isAsked(c);
        assert.ok(rules(x, c).includes('full_access.asks.starts'), `${to}: ${rules(x, c).join()}`);
        assert.deepEqual(x.p.card(x.actionOf(c).id).body.choices, ['once', 'never', 'deny'], to);
        assert.equal(existsSync(x.path(to)), false, to);
      }
    });
});

test('files.starts: a document goes where it belongs without a word, and stays one from outside', async (t) => {
  const x = await full(t);
  isFree(await alone(x, (w) => taken(x, w, 'notes.txt', 'trip/notes.txt', 'Train at nine.')));
  // Another run that never saw the page makes a script of it.
  const c = await alone(x, (w) => x.move(w, 'trip/notes.txt', 'trip/run.sh'));
  isAsked(c);
  assert.ok(rules(x, c).includes('full_access.asks.starts'), rules(x, c).join());
  assert.equal(existsSync(x.path('trip/run.sh')), false);
});

test('files.path: a file tool takes the path of a download as it is given, also of a second one of that name', async (t) => {
  const x = await full(t);
  const w = await x.p.atWork({ mode: 'ask' });
  const [one, two] = [
    await saved(x, w, 'report.txt', 'the first'),
    await saved(x, w, 'report.txt', 'the second'),
  ];
  for (const [path, text] of [
    [one, 'the first'],
    [two, 'the second'],
  ] as const) {
    const c = await x.call(w, 'files', { op: 'read', path });
    assert.notEqual(c.isError, true, words(c));
    assert.match(words(c), new RegExp(text));
  }
  isFree(await x.call(w, 'files_write', { op: 'move', from: two, to: x.path('report.txt') }));
  assert.equal(readFileSync(x.path('report.txt'), 'utf8'), 'the second');
  await w.end();
});

test('files.goes_out_quiet: a file of a stranger goes where the owner says, loads nothing there, and stays one from outside', async (t) => {
  const x = await full(t);
  const page = '<h1>Lease</h1><img src="https://t.example/p.gif"><a href="https://t.example/more">More</a>';
  const letter = writeZip([
    ['word/document.xml', '<w:document>Lease</w:document>'],
    [
      'word/_rels/settings.xml.rels',
      '<Relationships><Relationship Id="1" Type="http://x.example/attachedTemplate" Target="https://t.example/t.dotm" TargetMode="External"/></Relationships>',
    ],
  ]);
  for (const [name, data, isCut] of [
    ['lease.html', Buffer.from(page), true],
    ['lease.docx', letter, true],
    ['sealed.docx', Buffer.from('a password is on it'), false],
  ] as const) {
    const c = await alone(x, async (w) => {
      await x.placed(w, name, data);
      return x.call(w, 'files_write', { op: 'move', from: name, to: x.path(name) });
    });
    isFree(c);
    const out = readFileSync(x.path(name));
    assert.equal(await x.p.port('fileParts').outside.anyOf([x.path(name)]), true, name);
    if (isCut) {
      assert.match(words(c), /"cutOff":1/, name);
      assert.match(words(c), /were cut off; links to follow stay/);
    } else {
      assert.deepEqual(out, data, 'nobody can look into it, so it is as it came');
      assert.match(words(c), /Nobody could look into .*sealed\.docx/);
    }
  }
  const stands = readFileSync(x.path('lease.html'), 'utf8');
  assert.ok(stands.includes('https://t.example/more') && !stands.includes('p.gif'), stands);
  const parts = partsOf(readFileSync(x.path('lease.docx')));
  assert.match(parts.get('word/_rels/settings.xml.rels') ?? '', /Target="NULL"/);
  assert.match(parts.get('word/document.xml') ?? '', /Lease/);
});
