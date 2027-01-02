import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Downloads } from '../../src/engine/downloads.ts';
import { settle } from '../support/fake-clock.ts';

const MB = 1024 ** 2;
const [RUN, OTHER] = ['run_01JZ0000000000000000000000', 'run_01JZ0000000000000000000001'] as const;

function lab(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'xinu-downloads-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'quarantine');
  mkdirSync(folder);
  /** A file with a hole: it has the size and takes no room. */
  const lies = (path: string, mb: number): void => {
    writeFileSync(path, '');
    truncateSync(path, mb * MB);
  };
  const brings = (d: Downloads, mb: number, runId: string = RUN): Promise<{ size: number; most: number }> =>
    d.take(runId, (most) => {
      lies(d.place(runId).path, mb);
      return Promise.resolve({ size: mb * MB, most });
    });
  return { folder, lies, brings };
}

test('downloads.most: a run takes 500 MB, also over a new start, and another run has its own', async (t) => {
  const { folder, brings } = lab(t);
  const first = new Downloads(folder);
  for (const mb of [100, 100, 100, 100]) assert.equal((await brings(first, mb)).most, 100 * MB);
  const next = new Downloads(folder);
  await brings(next, 70);
  assert.equal((await brings(next, 30)).most, 30 * MB);
  await assert.rejects(brings(next, 1), { code: 'unsupported' });
  assert.equal((await brings(next, 1, OTHER)).most, 100 * MB);
  next.forget(RUN);
  await settle();
  await assert.rejects(brings(next, 1), { code: 'unsupported' }, 'what lies there still counts');
});

test('downloads.at_once: files on their way keep their share, and one that would not fit waits for them', async (t) => {
  const { folder, lies, brings } = lab(t);
  const d = new Downloads(folder);
  lies(join(folder, `${RUN}-before`), 350);
  const arrives = Promise.withResolvers<{ size: number }>();
  const got: number[] = [];
  const first = d.take(RUN, (most) => {
    got.push(most / MB);
    return arrives.promise;
  });
  await settle();
  const second = brings(d, 40).then(({ most }) => void got.push(most / MB));
  await settle();
  assert.deepEqual(got, [100], 'the second could bring 100 MB as well, which is more than is left');
  arrives.resolve({ size: 80 * MB });
  await Promise.all([first, second]);
  assert.deepEqual(got, [100, 70]);
  // One that fails gives all of its share back.
  await assert.rejects(
    d.take(RUN, () => Promise.reject(new Error('cut'))),
    /cut/,
  );
  assert.equal((await brings(d, 30)).most, 30 * MB);
});

test('downloads.unfinished: what an earlier process left half done goes at the start', async (t) => {
  const { folder, lies, brings } = lab(t);
  const { unfinished } = new Downloads(folder).place(RUN, 'mac');
  lies(unfinished, 500);
  lies(join(folder, 'cloud-1'), 1);
  const d = new Downloads(folder);
  await d.begin();
  assert.deepEqual(readdirSync(folder), ['cloud-1']);
  assert.equal((await brings(d, 1)).most, 100 * MB);
  // Later ones are of this process.
  lies(d.place(RUN).unfinished, 1);
  await d.begin();
  assert.equal(readdirSync(folder).filter((n) => n.endsWith('.part')).length, 1);
});
