import assert from 'node:assert/strict';
import { test } from 'node:test';
import { whereabouts } from '../../src/tools/files/attachments.ts';
import { registerFilePreview } from '../../src/tools/files/previews.ts';
import { coreTools, refusedWith } from '../support/core-tools.ts';

/** What the frameworks of macOS do not open. */
const CLOSED = ['.ogg', '.oga', '.opus', '.webm', '.mkv', '.avi'];
const attached = (name: string): string =>
  whereabouts({ blob: 'a'.repeat(64), name, mediaType: 'application/octet-stream' });

test('files.recordings: with a part that listens, a kind it cannot open asks for a copy that it can', async (t) => {
  const x = await coreTools(t, {
    wire: () => registerFilePreview('.m4a', () => Promise.resolve(null), 'transcript'),
  });
  for (const suffix of CLOSED) {
    const w = await x.p.atWork();
    await x.placed(w, `talk${suffix}`, 'sound');
    const c = await x.call(w, 'files', { op: 'read', path: `talk${suffix}` });
    refusedWith(c, 'unsupported', /^unsupported \(not_built\): .* of this kind yet\.\n.*\.m4a, \.mp3/);
    await w.end();
    assert.match(attached(`talk${suffix}`), /not read: nothing here .* of this kind\. .*copy as \.m4a/);
  }
  const w = await x.p.atWork();
  await x.placed(w, 'talk.m4a', 'sound');
  const heard = await x.call(w, 'files', { op: 'read', path: 'talk.m4a' });
  refusedWith(heard, 'invalid_argument', /read with the tool transcript/);
  assert.match(attached('talk.m4a'), /transcript writes down what is said in it/);
  await w.end();
});

test('files.recordings: while the part that listens is off, no copy is asked for', async (t) => {
  const x = await coreTools(t);
  for (const suffix of ['.m4a', '.ogg']) {
    const w = await x.p.atWork();
    await x.placed(w, `talk${suffix}`, 'sound');
    const c = await x.call(w, 'files', { op: 'read', path: `talk${suffix}` });
    refusedWith(c, 'unsupported', /^unsupported \(needs_you\): .* is off\./);
    await w.end();
    assert.doesNotMatch(attached(`talk${suffix}`), /copy/);
  }
});
