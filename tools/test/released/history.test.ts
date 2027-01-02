import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkHistory } from '../../src/released/history.ts';
import { type Repo, scratchRepo } from '../helpers.ts';

const said = ({ dir }: Repo): string[] => checkHistory(dir).map((f) => `${f.rule} ${f.file}`);
const FILE = 'releases/0.1.0/proto.json';

test('released.history: a release that was once kept is missed, however it went', (t) => {
  const r = scratchRepo(t);
  r.write('README.md', 'one');
  r.commit('first');
  assert.deepEqual(said(r), []);

  // A side of a merge brings it, and the merge leaves it out. Nothing in the tree says that it was ever there.
  r.git('switch', '--quiet', '-c', 'release');
  r.write(FILE, '{}');
  r.commit('release 0.1.0');
  assert.deepEqual(said(r), []);
  r.git('switch', '--quiet', 'main');
  r.write('README.md', 'two');
  r.commit('other work');
  r.git('merge', '--quiet', '--strategy=ours', '-m', 'join', 'release');
  assert.deepEqual(said(r), [`release-lost ${FILE}`]);

  r.git('checkout', '--quiet', 'release', '--', FILE);
  r.commit('it is back');
  assert.deepEqual(said(r), []);

  // Another name, and another content together with the digest that would vouch for it.
  r.git('mv', 'releases/0.1.0', 'releases/old');
  r.commit('tidy');
  assert.deepEqual(said(r), [`release-lost ${FILE}`]);
  r.write(FILE, '{"other":1}');
  r.commit('made again');
  assert.deepEqual(said(r), [`release-changed ${FILE}`]);
  r.write(FILE, '{}');
  r.write('releases/0.2.0/proto.json', '{}');
  r.write('releases/next/note.md', 'x');
  r.commit('as it was, and one more');
  assert.deepEqual(said(r), []);
  r.git('rm', '--quiet', 'releases/next/note.md');
  r.commit('the notes went into the release');
  assert.deepEqual(said(r), []);

  r.git('rm', '-r', '--quiet', 'releases/0.1.0');
  r.write('releases/left-out.json', '{"0.1.0": " "}');
  r.commit('without a reason');
  assert.deepEqual(said(r), [`release-lost ${FILE}`]);
  r.write('releases/left-out.json', '{"0.1.0": "0.2.0 has the same tables, and the room is full"}');
  r.commit('with its reason');
  assert.deepEqual(said(r), []);
});

test('released.history: a part of the history is no answer', (t) => {
  const from = scratchRepo(t);
  from.commit('one');
  from.commit('two');
  const to = scratchRepo(t);
  to.git('fetch', '--quiet', '--depth=1', `file://${from.dir}`, 'main');
  to.git('reset', '--quiet', 'FETCH_HEAD');
  assert.deepEqual(said(to), ['history-not-whole releases']);
});
