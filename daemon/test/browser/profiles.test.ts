import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Profiles } from '../../src/browser/profiles.ts';

const [A, B] = ['acc_a', 'acc_b'];
/** What the browser has kept, with its real folders, and a list of accounts that the test holds. */
function lab(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'xinu-profiles-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const s = { installation: 'one', there: [A, B], fails: false };
  const put = (...path: string[]): void => {
    mkdirSync(join(folder, ...path), { recursive: true });
    writeFileSync(join(folder, ...path, 'Cookies'), 'kept');
  };
  const has = (...path: string[]): boolean => existsSync(join(folder, ...path, 'Cookies'));
  const cleared: string[] = [];
  /** As each start of the daemon makes it. */
  const start = (): Profiles =>
    new Profiles({
      folder,
      clear(key, o) {
        if (s.fails) return Promise.reject(new Error('somebody is at work there'));
        cleared.push(`${key}${o?.shared === true ? ' shared' : ''}`);
        const names = readdirSync(join(folder, key)).filter(
          (n) => o?.shared !== true || !n.startsWith('acc_'),
        );
        for (const n of names) rmSync(join(folder, key, n), { recursive: true });
        return Promise.resolve();
      },
      installation: () => s.installation,
      isThere: (id) => s.there.includes(id),
    });
  const mark = (): string => readFileSync(join(folder, '.installation'), 'utf8');
  return { s, put, has, start, cleared, mark };
}

test('profiles.first: what a space shared before goes once, and the folder of an account stays', async (t) => {
  const x = lab(t);
  x.put('work', 'Default');
  x.put('work', A);
  await x.start().ready();
  assert.deepEqual([x.has('work', 'Default'), x.has('work', A), x.mark()], [false, true, 'one']);
  x.put('work', 'Default');
  await x.start().ready();
  assert.equal(x.has('work', 'Default'), true, 'public pages have it from then on');
});

test('profiles.restore: after a restore nobody is signed in anywhere, for the rows are of another time', async (t) => {
  const x = lab(t);
  await x.start().ready();
  x.put('work', A);
  x.put('personal', B);
  x.s.installation = 'two';
  await x.start().ready();
  assert.deepEqual([x.has('work', A), x.has('personal', B), x.mark()], [false, false, 'two']);
});

test('profiles.left: the folder of an account that is in no list goes, and no other', async (t) => {
  const x = lab(t);
  await x.start().ready();
  x.put('work', A);
  x.put('work', B);
  x.s.there = [B];
  await x.start().ready();
  assert.deepEqual([x.has('work', A), x.has('work', B)], [false, true]);
});

test('profiles.fails: until it is in order nobody gets in, and the next one tries it again', async (t) => {
  const x = lab(t);
  await x.start().ready();
  x.put('work', A);
  [x.s.installation, x.s.fails] = ['two', true];
  const p = x.start();
  await assert.rejects(p.ready(), /at work there/);
  assert.equal(x.mark(), 'one', 'it is not noted as done');
  x.s.fails = false;
  await Promise.all([p.ready(), p.ready()]);
  assert.deepEqual([x.has('work', A), x.mark(), x.cleared], [false, 'two', ['work']]);
});
