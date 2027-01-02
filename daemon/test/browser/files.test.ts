import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Download, Page } from 'playwright-core';
import { TabFiles } from '../../src/browser/files.ts';
import type { PageView } from '../../src/browser/tabs.ts';
import { Downloads } from '../../src/engine/downloads.ts';
import { FakeClock, settle } from '../support/fake-clock.ts';

function lab(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'xinu-files-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const downloads = new Downloads(join(root, 'quarantine'));
  const files = new TabFiles({
    ...{ clock: new FakeClock(), quarantine: join(root, 'quarantine'), scratch: join(root, 'scratch') },
    ...{ room: () => undefined, allowance: () => downloads },
  });
  mkdirSync(files.downloads, { recursive: true });
  const cancelled: string[] = [];
  const person = {};
  /** A page of this person, or a window that one of them has opened. */
  const page = (opener: Page | null = null): Page => {
    const p = Object.assign(new EventEmitter(), { context: () => person }) as unknown as Page;
    files.watch(p, Promise.resolve(opener));
    return p;
  };
  const sends = async (p: Page, text: string): Promise<void> => {
    const path = join(files.downloads, text);
    writeFileSync(path, text);
    const d = {
      ...{ suggestedFilename: () => 'list.txt', path: () => Promise.resolve(path) },
      ...{ cancel: () => Promise.resolve(void cancelled.push(text)), delete: () => Promise.resolve() },
    };
    (p as unknown as EventEmitter).emit('download', d as unknown as Download);
    await settle();
  };
  return { files, page, sends, cancelled };
}

test('files.of_the_page: a file counts for the page that asked, and not for another tab of the same person', async (t) => {
  const x = lab(t);
  const [asks, other] = [x.page(), x.page()];
  const taken = async (press: () => Promise<unknown>): Promise<string> =>
    readFileSync((await x.files.take({ page: asks } as unknown as PageView, 'run_1', press)).path, 'utf8');

  const got = await taken(async () => {
    await x.sends(other, 'of the other site');
    await x.sends(x.page(other), 'of a window of the other site');
    await x.sends(asks, 'mine');
  });
  assert.equal(got, 'mine');
  assert.deepEqual(x.cancelled.slice(0, 2), ['of the other site', 'of a window of the other site']);

  // Many a link opens a window for its file.
  assert.equal(await taken(() => x.sends(x.page(asks), 'in a window')), 'in a window');
  x.cancelled.length = 0;
  await x.sends(asks, 'nobody asked');
  assert.deepEqual(x.cancelled, ['nobody asked']);
});
