import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { PRESENT } from '../../src/access/rows.ts';
import type { Manifest } from '../../src/access/manifest.ts';
import type { Called } from '../../src/tools/types.ts';
import { OwnStores } from '../fakes/own-stores.ts';
import { words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { manifests, onRow, turnOn, wireAccess } from '../support/full-access.ts';
import { type Papers, isFree, papers } from '../support/papers.ts';
import { ruleIds } from '../support/policy-table.ts';

const DAY = 24 * 60 * 60_000;
/** The manifest of this build, with the mailbox of a later lane. */
const WITH_MAIL: Manifest = {
  ...PRESENT,
  on: [...PRESENT.on, onRow('mail.trash', 'own', 'files.trash')],
};
const lists = manifests(WITH_MAIL);

interface Full extends Papers {
  s: OwnStores;
  move: (w: AtWork, from: string, to: string) => Promise<Called>;
  trashAll: (w: AtWork, ...names: string[]) => Promise<Called>;
}
async function full(t: TestContext, isOn = true): Promise<Full> {
  let account = '';
  const s = new OwnStores(() => account);
  const x = await papers(t, {
    wire(h) {
      wireAccess(h, lists);
      s.wire(h);
    },
  });
  account = x.p.mail;
  if (isOn) turnOn(x.p, [], WITH_MAIL);
  return Object.assign(x, {
    s,
    move: (w: AtWork, from: string, to: string) =>
      x.call(w, 'files_write', { op: 'move', from: x.path(from), to: x.path(to) }),
    trashAll: (w: AtWork, ...names: string[]) =>
      x.call(w, 'files_write', { op: 'trash', paths: names.map(x.path) }),
  });
}
const text = (path: string): string => readFileSync(path, 'utf8');
const rules = (x: Papers, c: Called): string[] => ruleIds(x.actionOf(c).decision);
const isAsked = (c: Called): void => assert.equal(c.wait?.needs, 'approval', words(c));

test('access.own: files in a folder of the owner are changed, moved and put into the Trash unasked', async (t) => {
  const x = await full(t);
  const w = await x.p.atWork({ mode: 'ask', attended: 0 });
  x.put('papers/tool.py', 'print(1)');
  // A program is no plain document, so it is not on the free list.
  const c = await x.write(w, 'tool.py', 'print(2)');
  isFree(c);
  assert.deepEqual(rules(x, c), ['full_access.own']);
  isFree(await x.move(w, 'tool.py', 'other.py'));
  assert.equal(text(x.path('other.py')), 'print(2)');
  isFree(await x.trashAll(w, 'other.py'));
  assert.equal(existsSync(x.path('other.py')), false);
  assert.equal(readdirSync(x.trash).length, 1);
  // From its own workspace into the folder, too.
  isFree(await x.call(w, 'files_write', { op: 'write', path: 'made.py', content: 'x' }));
  isFree(await x.call(w, 'files_write', { op: 'move', from: 'made.py', to: x.path('made.py') }));
  assert.equal(x.p.cards('approval').length, 0);
});

test('access.own: without it all of these ask as before', async (t) => {
  const x = await full(t, false);
  x.put('papers/a.py', 'a');
  for (const act of [
    (w: AtWork) => x.write(w, 'a.py', 'b'),
    (w: AtWork) => x.move(w, 'a.py', 'b.py'),
    (w: AtWork) => x.trashAll(w, 'a.py'),
  ]) {
    const c = await act(await x.p.atWork({ mode: 'ask' }));
    isAsked(c);
    assert.deepEqual(rules(x, c), ['mode.ask']);
  }
});

test('access.own: after text from outside only what keeps the earlier version goes', async (t) => {
  const x = await full(t);
  x.put('papers/plan.txt', 'old');
  x.put('papers/a.py', 'a');
  const w = await x.p.atWork({ mode: 'ask' });
  x.taint(w);
  isFree(await x.write(w, 'plan.txt', 'new'));
  for (const act of [
    (w: AtWork) => x.write(w, 'a.py', 'b'),
    (w: AtWork) => x.move(w, 'a.py', 'b.py'),
    (w: AtWork) => x.trashAll(w, 'a.py'),
  ]) {
    const w = await x.p.atWork({ mode: 'ask' });
    x.taint(w);
    const c = await act(w);
    isAsked(c);
    assert.ok(rules(x, c).includes('tight.untrusted'));
  }
});

test("access.own: a folder that others can read is no longer the owner's alone", async (t) => {
  const x = await full(t);
  // A name that a service gives its folder.
  mkdirSync(x.path('Dropbox'));
  x.put('papers/Dropbox/a.py', 'a');
  const c = await x.write(await x.p.atWork({ mode: 'ask' }), 'Dropbox/a.py', 'b');
  isAsked(c);
  assert.ok(!rules(x, c).includes('full_access.own'), rules(x, c).join());
});

test('access.trash: 20 in one move and 100 in the day of the owner', async (t) => {
  const x = await full(t);
  let n = 0;
  const trash = (w: AtWork, items: number, more: JsonObject = {}): Promise<Called> =>
    x.call(w, 'mail', { op: 'trash', store: 'my mail', title: `Move ${++n}`, items, ...more });
  const fresh = (): Promise<AtWork> => x.p.atWork({ mode: 'ask' });
  const w = await fresh();
  isFree(await trash(w, 5));
  const many = await trash(await fresh(), 21);
  isAsked(many);
  assert.ok(rules(x, many).includes('floor.bulk_trash'));
  for (const items of [20, 20, 20, 20, 15]) isFree(await trash(w, items));
  const over = await trash(await fresh(), 1);
  isAsked(over);
  assert.ok(rules(x, over).includes('floor.bulk_trash'));
  await x.p.clock.advance(DAY);
  isFree(await trash(await fresh(), 20));
});
