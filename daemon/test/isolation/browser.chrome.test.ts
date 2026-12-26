import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type ChromeLab, chromeLab, noChrome } from '../support/chrome-lab.ts';
import { count, newMark } from './support/marks.ts';

const SITE = 'https://shop.example.com/';

const filesIn = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));
/** Every file of an installation as one text, the one of the cookies with its names too. */
const heldIn = (x: ChromeLab): string =>
  filesIn(x.folder)
    .map((f) => readFileSync(f, 'latin1'))
    .join('\n');

/** ST-160: what a page keeps in the browser of one person is not there for the browser of another. */
test(
  'isolation.browser: the profile of each is its own, and so is what a page keeps in it',
  { skip: noChrome },
  async (t) => {
    // One after the other, so that there is never more than one Chrome of a test at a time.
    const both = [
      { x: await chromeLab(t), mark: newMark('A') },
      { x: await chromeLab(t), mark: newMark('B') },
    ];
    const seen: string[] = [];
    for (const { x, mark } of both) {
      x.web.set('/', (_, { headers }) => {
        seen.push(String(headers['cookie'] ?? ''));
        return { body: '<title>Shop</title>' };
      });
      const chrome = await x.start();
      const page = await chrome.profile.newPage();
      await page.goto(SITE);
      const kept = await page.evaluate(`(() => {
      const had = [document.cookie, ...Object.values(localStorage)].join(' ');
      document.cookie = 'mark=${mark.text}; max-age=86400; secure';
      localStorage.setItem('mark', '${mark.text}');
      return had;
    })()`);
      assert.equal(String(kept).trim(), '', 'nothing of anybody was there');
      await page.reload();
      await chrome.close();
    }
    const [a, b] = both;
    assert.ok(a !== undefined && b !== undefined);
    assert.deepEqual(seen, ['', `mark=${a.mark.text}`, '', `mark=${b.mark.text}`]);
    for (const [one, other] of [
      [a, b],
      [b, a],
    ] as const) {
      assert.ok(count(heldIn(one.x), one.mark) > 0, 'control: the profile holds what the page kept');
      assert.equal(count(heldIn(one.x), other.mark), 0);
      // Nobody but its own account opens it, whatever lies in it.
      assert.equal(statSync(join(one.x.folder, 'work')).mode & 0o077, 0);
    }
    // It is kept for its own person, and for the next start.
    const again = await a.x.start();
    const page = await again.profile.newPage();
    await page.goto(SITE);
    assert.equal(seen.at(-1), `mark=${a.mark.text}`);
  },
);
