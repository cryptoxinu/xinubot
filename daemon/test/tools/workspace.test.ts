import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { RunWorkspaces } from '../../src/engine/workspace.ts';
import { noteFiles } from '../../src/store/file-records.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { digestOf } from '../../src/tools/files/tree.ts';
import { NO_LABELS, codeIs, tempStore } from '../support/temp-store.ts';

const RUN = 'run_01JZ0000000000000000000000';
const OTHER = 'run_01JZ0000000000000000000001';
const TAINTED: Labels = { ...NO_LABELS, untrusted: true };

function lab(t: TestContext) {
  const s = tempStore(t);
  const ws = new RunWorkspaces({ dataRoot: s.dir.root, blobs: () => s.blobs, store: () => s.store });
  const root = join(s.dir.root, 'workspaces', RUN);
  return { s, ws, root, files: join(root, 'files') };
}
async function* chunks(...texts: string[]): AsyncGenerator<Uint8Array> {
  for (const text of texts) yield await Promise.resolve(Buffer.from(text));
}
const put = (path: string, text: string): void => writeFileSync(path, text);

test('file_labels.placed', async (t) => {
  const { s, ws, root } = lab(t);
  const labels = { ...NO_LABELS, private: true, privateSources: ['mail:box'] };
  // Somebody else had the same letter first. What this conversation knows of it counts, and not the row of the bytes.
  const { sha256: blob } = await s.blobs.put(chunks('a letter'), {
    ...{
      mediaType: 'text/plain',
      maxBytes: 100,
      origin: 'untrusted',
      labels: { ...TAINTED, spaces: ['personal'] },
    },
  });
  const threadId = s.thread();
  const letter = { blob, threadId };
  await assert.rejects(ws.place(RUN, letter, 'a'), codeIs('not_found'));
  s.store.tx((tx) => noteFiles(tx, { holder: 'a step', threadId, files: [blob], origin: 'owner', labels }));
  const path = await ws.place(RUN, letter, '../../.zshrc');
  assert.equal(path, 'files/in/zshrc');
  assert.equal(readFileSync(join(root, path), 'utf8'), 'a letter');
  assert.deepEqual(ws.labelsOf(RUN, path), { relPath: path, sha256: blob, origin: 'owner', labels });
  assert.equal(await ws.place(RUN, letter, 'zshrc'), 'files/in/zshrc-2');
  assert.match(await ws.place(RUN, letter, 'x\u202etxt.sh'), /^files\/in\/xtxt\.sh$/);
  assert.equal(await ws.place(RUN, letter, '/'), 'files/in/file');
  await assert.rejects(ws.place(RUN, { blob: 'f'.repeat(64), threadId }, 'a'), codeIs('not_found'));

  mkdirSync(join(s.dir.root, 'quarantine'), { recursive: true });
  put(join(s.dir.root, 'quarantine/one'), '#!/bin/sh');
  const script = await ws.place(RUN, { quarantine: 'one' }, 'run.sh');
  assert.equal(ws.labelsOf(RUN, script).origin, 'untrusted');
  assert.deepEqual(ws.untrusted(RUN), [script]);
  // What is known of where a download came from stays with it, and no label makes it a trusted one.
  const from = { spaces: ['work'], private: true, untrusted: false, privateSources: ['acc_1/f1'] };
  const known = await ws.place(RUN, { quarantine: 'one', labels: from }, 'known.txt');
  const { origin, labels: noted } = ws.labelsOf(RUN, known);
  assert.deepEqual([origin, noted], ['untrusted', { ...from, untrusted: true }]);
  // One of a bot's own Mac goes nowhere without what came with it.
  const ofMac = `${RUN}-mac-00000000-0000-4000-8000-000000000001`;
  put(join(s.dir.root, 'quarantine', ofMac), 'of the Mac');
  for (const labels of [undefined, { ...from, private: false }, { ...from, spaces: [] }])
    await assert.rejects(
      ws.place(RUN, { quarantine: ofMac, ...(labels === undefined ? {} : { labels }) }, 'a'),
      codeIs('invalid_argument'),
    );
  await ws.place(RUN, { quarantine: ofMac, labels: from }, 'of-the-mac.txt');
  // One of a project in there has the labels of the project, private or not, and never none at all.
  const ofWork = `${RUN}-work-00000000-0000-4000-8000-000000000002`;
  put(join(s.dir.root, 'quarantine', ofWork), 'of a project');
  await assert.rejects(ws.place(RUN, { quarantine: ofWork }, 'a'), codeIs('invalid_argument'));
  for (const labels of [NO_LABELS, from]) {
    const path = await ws.place(RUN, { quarantine: ofWork, labels }, 'of-a-project.txt');
    assert.deepEqual(ws.labelsOf(RUN, path).labels, { ...labels, untrusted: true });
  }
  assert.equal(statSync(join(root, script)).mode & 0o111, 0, 'a download cannot be started');
  await assert.rejects(ws.place(RUN, { quarantine: '../xinu.db' }, 'a'), codeIs('invalid_argument'));
});

test('file_labels.placed_at_once: two files of one name that come at the same moment both stay', async (t) => {
  const { s, root } = lab(t);
  const threadId = s.thread();
  const texts = new Map<string, string>();
  for (const text of ['one', 'two']) {
    const as = { origin: 'owner' as const, labels: { ...NO_LABELS, privateSources: [text] } };
    const { sha256: blob } = await s.blobs.put(chunks(text), {
      ...{ mediaType: 'text/plain', maxBytes: 100, ...as },
    });
    s.store.tx((tx) => noteFiles(tx, { holder: `step ${text}`, threadId, files: [blob], ...as }));
    texts.set(blob, text);
  }
  // Both are there after the same number of turns. With files of a disk it would be chance.
  const atOnce = Object.create(s.blobs, {
    open: { value: (blob: string) => chunks(texts.get(blob) ?? '') },
  }) as typeof s.blobs;
  const ws = new RunWorkspaces({ dataRoot: s.dir.root, blobs: () => atOnce, store: () => s.store });
  const paths = await Promise.all(
    [...texts.keys()].map((blob) => ws.place(RUN, { blob, threadId }, 'letter.txt')),
  );
  assert.deepEqual(paths.toSorted(), ['files/in/letter-2.txt', 'files/in/letter.txt']);
  assert.deepEqual(
    paths.map((path) => [
      readFileSync(join(root, path), 'utf8'),
      ws.labelsOf(RUN, path).labels.privateSources,
    ]),
    [...texts.values()].map((text) => [text, [text]]),
  );
});

test('file_labels.unknown_and_job', async (t) => {
  const { ws, files } = lab(t);
  await ws.open(RUN);
  put(join(files, 'a'), 'one');
  const unknown = ws.labelsOf(RUN, 'files/a');
  assert.ok(unknown.labels.private && unknown.labels.untrusted && unknown.origin === 'untrusted');
  ws.note(RUN, {
    relPath: 'files/a',
    sha256: sha256(Buffer.from('one')),
    origin: 'agent',
    labels: NO_LABELS,
  });
  assert.equal(ws.labelsOf(RUN, 'files/a').origin, 'agent');

  const before = ws.look(RUN);
  put(join(files, 'b'), 'made');
  mkdirSync(join(files, 'deep'));
  put(join(files, 'deep/c'), 'made');
  symlinkSync('/etc/hosts', join(files, 'link'));
  const changed = await ws.noteChanged(RUN, before, { origin: 'agent', labels: TAINTED });
  assert.deepEqual(changed.sort(), ['files/b', 'files/deep/c']);
  assert.deepEqual(ws.labelsOf(RUN, 'files/deep/c').labels, TAINTED);
  assert.deepEqual(ws.labelsOf(RUN, 'files/a').labels, NO_LABELS);

  // The same bytes under another name were never recorded there; nor were other bytes under the same name.
  put(join(files, 'a'), 'two');
  assert.equal(ws.labelsOf(RUN, 'files/a').origin, 'untrusted');
  put(join(files, 'd'), 'one');
  assert.equal(ws.labelsOf(RUN, 'files/d').origin, 'untrusted');
  put(join(files, '..', 'labels.json'), 'broken');
  assert.equal(ws.labelsOf(RUN, 'files/b').origin, 'untrusted');
});

test('file_labels.killed_between', async (t) => {
  const { ws, files } = lab(t);
  await ws.open(RUN);
  const note = (text: string, labels: Labels): void =>
    ws.note(RUN, { relPath: 'files/a', sha256: sha256(Buffer.from(text)), origin: 'agent', labels });
  note('old', TAINTED);
  put(join(files, 'a'), 'old');
  // The new record is there and the new bytes never came: the old file keeps what is known of it.
  note('new', NO_LABELS);
  assert.deepEqual(ws.labelsOf(RUN, 'files/a').labels, TAINTED);
  put(join(files, 'a'), 'new');
  assert.deepEqual(ws.labelsOf(RUN, 'files/a').labels, NO_LABELS);
});

test('workspace.sweep', async (t) => {
  const { ws, root, files } = lab(t);
  await ws.open(RUN);
  await ws.open(OTHER);
  mkdirSync(join(files, 'locked'));
  put(join(files, 'locked/a'), 'x');
  chmodSync(join(files, 'locked'), 0);
  await ws.sweep((id) => id === OTHER);
  assert.ok(!existsSync(root));
  assert.ok(existsSync(join(root, '..', OTHER, 'files')));
  await ws.remove(RUN);
  await assert.rejects(async () => ws.open('../x'), codeIs('invalid_argument'));
});

test('workspace.sweep_keeps_what_a_link_leads_to', async (t) => {
  const { s, ws, files } = lab(t);
  await ws.open(RUN);
  const outside = join(s.dir.root, '..', 'outside');
  mkdirSync(outside);
  put(join(outside, 'kept'), 'x');
  symlinkSync(outside, join(files, 'link'));
  await ws.remove(RUN);
  assert.ok(!existsSync(files));
  assert.ok(existsSync(join(outside, 'kept')));
});

/** On a Mac /var is a link, and so may be the folder that the owner gave for the data. */
test('workspace.rescue_behind_a_link', async (t) => {
  const { s, files } = lab(t);
  const link = join(s.dir.root, '..', 'data-link');
  symlinkSync(s.dir.root, link);
  const digests: string[] = [];
  const ws = new RunWorkspaces({
    ...{ dataRoot: link, blobs: () => s.blobs, store: () => s.store },
    rescue: async (_, copies) => {
      for (const { real } of copies) digests.push(await digestOf(real));
    },
  });
  await ws.open(RUN);
  put(join(files, 'letter'), 'dear all');
  const digest = sha256(Buffer.from('dear all'));
  ws.take(RUN, [{ path: '/gone/letter', sha256: digest }]);
  await ws.remove(RUN);
  assert.deepEqual(digests, [digest]);
  assert.ok(!existsSync(files));
});

/** Before every command all files are looked at. The record is read once for all of them and not once for each. */
test('file_labels.many_files', async (t) => {
  const { ws, files } = lab(t);
  await ws.open(RUN);
  const before = ws.look(RUN);
  for (let n = 0; n < 3000; n++) put(join(files, `f${n}`), String(n));
  await ws.noteChanged(RUN, before, { origin: 'agent', labels: NO_LABELS });
  put(join(files, 'f7'), 'changed since');
  const began = process.cpuUsage();
  assert.deepEqual(ws.untrusted(RUN), ['files/f7']);
  const { user, system } = process.cpuUsage(began);
  assert.ok(user + system < 3_000_000, `${(user + system) / 1e6} s of the processor`);
  // What is remembered of a file does not outlive a change, also one of the same length with its old time set again.
  const { atime, mtime } = statSync(join(files, 'f1000'));
  put(join(files, 'f1000'), '0001');
  utimesSync(join(files, 'f1000'), atime, mtime);
  assert.deepEqual(ws.untrusted(RUN).sort(), ['files/f1000', 'files/f7']);
  put(join(files, 'f7'), '7');
  assert.deepEqual(ws.untrusted(RUN), ['files/f1000']);
});
