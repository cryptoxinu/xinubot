import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { calls, then } from '../documents/support/talk.ts';
import { ownerRoot } from '../support/folders.ts';
import { openFolder } from '../support/open-folder.ts';
import { setting, signs } from '../support/strangers.ts';
import { type PictureTest, answers, pictureDaemon, saidIn } from './support/whole.ts';

const labelsIn = (d: PictureTest, sql: string, ...at: string[]): Labels =>
  JSON.parse(String(d.rows(sql, ...at)[0]?.['labels'])) as Labels;
const looks = (file: string) => [
  calls('look', { op: 'at', file, question: 'Which colour is the door?' }),
  answers('Green.'),
  answers('The door is green.'),
];

test('pictures.own: a picture in an opened folder is the own of the owner, and one that was brought there is not', async (t) => {
  const papers = join(ownerRoot(t), 'papers');
  mkdirSync(papers);
  const [own, saved] = [join(papers, 'own.png'), join(papers, 'saved.png')];
  let digest = '';
  const d = await pictureDaemon(
    t,
    [
      ...looks(own),
      ...looks(saved),
      then(() => calls('look', { op: 'at', file: digest, question: 'Is it open?' })),
      answers('I do not have it.'),
    ],
    {
      quarantined: (paths) => Promise.resolve(paths.includes(saved)),
    },
  );
  const mine = d.eyes.picture({ text: 'EXIT', coverage: 2 });
  const theirs = d.eyes.picture({ text: 'WAY OUT', coverage: 2 });
  writeFileSync(own, mine.bytes);
  writeFileSync(saved, theirs.bytes);
  digest = theirs.blob;
  await openFolder(d, papers);
  const after = async (file: string): Promise<Labels> => {
    const thread = await d.thread();
    assert.equal(
      await d.ask(thread, `Which colour is the door in ${file}?`),
      'succeeded',
      d.lines.slice(-8).join(''),
    );
    return labelsIn(d, 'SELECT labels FROM threads WHERE id = ?', thread);
  };
  const folder = String(d.rows('SELECT id FROM folders')[0]?.['id']);

  const first = await after(own);
  assert.deepEqual([first.untrusted, first.private, first.ownFiles], [true, true, true]);
  assert.ok(first.privateSources.includes(`folder:${folder}`));
  const second = await after(saved);
  assert.deepEqual([second.untrusted, second.private, second.ownFiles], [true, true, undefined]);

  // Its digest opens nothing: nobody sent the picture or kept it, a look has only read it in its folder.
  const looked = d.eyes.calls.length;
  const third = await after(digest);
  assert.match(saidIn(d.script.seen.at(-1)), /there is no such file in this conversation/);
  assert.deepEqual([third.untrusted, third.private], [false, false]);
  assert.equal(d.eyes.calls.length, looked);

  // The bytes keep what was known of them, and what is kept of their words promises nothing.
  const blob = 'SELECT origin, labels FROM blobs WHERE sha256 = ?';
  assert.equal(d.rows(blob, mine.blob)[0]?.['origin'], 'untrusted');
  assert.equal(labelsIn(d, blob, mine.blob).ownFiles, true);
  assert.equal(labelsIn(d, blob, theirs.blob).ownFiles, undefined);
  for (const { labels } of d.rows('SELECT labels FROM picture_refs'))
    assert.equal((JSON.parse(String(labels)) as Labels).ownFiles, undefined);
});

test('pictures.own: with full access a picture in no folder still asks', async (t) => {
  const path = join(ownerRoot(t), 'scan.png');
  const d = await pictureDaemon(t, looks(path));
  writeFileSync(path, d.eyes.picture({ text: 'EXIT', coverage: 2 }).bytes);
  const { fullAccess } = (await d.phone.call('GET', '/policy')) as unknown as {
    fullAccess: { manifest: string };
  };
  await signs(d, d.phone, setting('full_access', { choice: 'on', manifest: fullAccess.manifest }));
  assert.equal(await d.ask(await d.thread(), `Which colour is the door in ${path}?`), 'needs_owner');
  assert.deepEqual(d.eyes.calls, [], 'nobody has opened it');
});
