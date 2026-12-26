import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { PRESENT } from '../../src/access/rows.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import type { ApprovedPackage } from '../../src/tools/packages/types.ts';
import type { Called } from '../../src/tools/types.ts';
import { below, refusedWith, said, words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { manifests, turnOn, wireAccess } from '../support/full-access.ts';
import { PackageWeb } from '../support/package-web.ts';
import { ruleIds } from '../support/policy-table.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { type WebLab, webLab } from '../support/web-lab.ts';

interface Lab extends WebLab {
  from: PackageWeb;
  run: (w: AtWork, command: string, more?: JsonObject) => Promise<Called>;
  save: (w: AtWork, path: string, content: string) => Promise<Called>;
}
/** The real tools with the real way to the web, on made-up sources of packages. */
async function lab(t: TestContext): Promise<Lab> {
  const x = await webLab(t, { wire: (h) => wireAccess(h, manifests(PRESENT)) });
  return Object.assign(x, {
    from: new PackageWeb(x.web, () => x.p.clock.now()),
    run: (w: AtWork, command: string, more: JsonObject = {}) =>
      x.call(w, 'shell', { op: 'run', command, ...more }),
    save: (w: AtWork, path: string, content: string) =>
      x.call(w, 'files_write', { op: 'write', path, content }),
  });
}
const comes = (x: Lab, c: Called): string[] => {
  assert.equal(c.wait?.needs, 'approval', words(c));
  return (x.actionOf(c).target['downloads'] as unknown as ApprovedPackage[])
    .map((p) => `${p.manager} ${p.name} ${p.version}`)
    .sort();
};

test('installs.card: the owner sees all that would come, by version and digest, before any of it is there', async (t) => {
  const x = await lab(t);
  x.from.npm('left', { '1.0.0': { says: { dependencies: { low: '^1' } } }, '1.1.0': { days: 2 } });
  x.from.npm('low', { '1.0.0': {} });
  x.from.npm('kept', { '3.0.0': {} });
  const w = await x.p.atWork({ mode: 'ask' });

  await t.test('with what it needs, and with what the folder has already', async () => {
    await x.save(w, 'package.json', '{"dependencies":{"kept":"^3.0.0","left":"^0.1.0"}}');
    const c = await x.run(w, 'npm install left@1.0.0');
    assert.deepEqual(comes(x, c), ['npm kept 3.0.0', 'npm left 1.0.0', 'npm low 1.0.0']);
    const card = JSON.stringify(x.p.card(x.actionOf(c).id).body);
    for (const name of ['left 1.0.0', 'low 1.0.0', 'kept 3.0.0'])
      assert.ok(card.includes(x.from.digests.get(name) ?? 'none'), name);
    assert.equal(textAt(x.actionOf(c).target, 'note'), '', 'nothing to warn of');
    assert.equal(x.web.asked.filter((a) => a.path.endsWith('.tgz')).length, 0);
    await x.answer(w, c, 'deny');
  });
  await t.test('a version of the last days is named as one', async () => {
    const c = await x.run(w, 'npm install left@1.1.0');
    assert.match(textAt(x.actionOf(c).target, 'note'), /less than a week.*left 1\.1\.0/);
    await x.answer(w, c, 'deny');
  });
  await t.test('what cannot be fetched is said at once, and no card asks for it', async () => {
    for (const [command, code, why] of [
      ['npm install nowhere', 'not_found', /has no nowhere/],
      ['npm install --registry https://example.com left', 'unsupported', /from no other address/],
      ['npm install https://example.com/x.tgz', 'unsupported', /from no other address/],
      ['brew install left', 'unsupported', /packages of brew cannot be fetched/],
      ['npx left', 'unsupported', /packages of npx cannot be fetched/],
      ['npm ci', 'invalid_argument', /only `npm install`/],
      ['cd sub && npm install left', 'invalid_argument', /give it as `cwd`/],
      ['pip3 install -r gone.txt', 'not_found', /there is no gone\.txt/],
    ] as const) {
      // One run ends after five refusals in a row.
      const other = await x.p.atWork({ mode: 'ask' });
      const no = await x.run(other, command);
      refusedWith(no, code, why);
      if (code === 'unsupported') assert.match(words(no), /The nearest thing: .*with your yes/);
      await other.end();
    }
    assert.deepEqual([...new Set(x.web.asked.map((a) => a.host))], ['registry.npmjs.org']);
  });
});

test('installs.week: full access answers what is pinned and out for a week, and nothing younger', async (t) => {
  const x = await lab(t);
  x.from.npm('left', { '1.0.0': { days: 8 }, '1.1.0': { days: 6 } });
  turnOn(x.p, [], PRESENT);
  const w = await x.p.atWork({ mode: 'ask' });
  const old = await x.run(w, 'npm install left@1.0.0');
  assert.equal(old.wait, undefined, words(old));
  assert.deepEqual(ruleIds(x.actionOf(old).decision), ['full_access.own']);
  const young = await x.run(w, 'npm install left@1.1.0');
  assert.deepEqual(comes(x, young), ['npm left 1.1.0']);
});

test(
  'installs.run: a yes brings exactly these files, and the job still has no way out',
  ON_MAC,
  async (t) => {
    const x = await lab(t);
    x.from.npm('left', { '1.0.0': { says: { dependencies: { low: '^1' } } } });
    x.from.npm('low', { '1.0.0': {} });
    x.from.pip('right', { '1.0': { needs: ['under>=1'] } });
    x.from.pip('under', { '1.0': {}, '2.0': {} });
    const w = await x.p.atWork({ mode: 'ask' });

    await t.test('npm', async () => {
      const c = await x.run(w, 'npm install left@1.0.0 && node -p "require(\'left\')"');
      const done = await x.answer(w, c);
      assert.equal(said(done)['exitCode'], 0, words(done));
      assert.match(below(done), /added 2 packages[^]*left 1\.0\.0/);
      assert.equal(existsSync(x.ws(w, 'node_modules/low/package.json')), true);
      const { labels, origin } = x.p.port('workspace').labelsOf(w.run.id, 'files/node_modules/low/index.js');
      assert.deepEqual([origin, labels.untrusted, labels.ownFiles ?? false], ['agent', true, false]);
      // It runs in later commands too, without a question.
      assert.match(below(await x.run(w, 'node -p "require(\'low\')"')), /low 1\.0\.0/);
    });
    await t.test('pip', async () => {
      const c = await x.run(
        w,
        'pip3 install right==1.0 && python3 -c "import right, under; print(right.WHO, under.WHO)"',
      );
      assert.deepEqual(comes(x, c), ['pip right 1.0', 'pip under 2.0']);
      const done = await x.answer(w, c);
      assert.match(below(done), /right 1\.0 under 2\.0/, words(done));
    });
    await t.test('a source that changed after the yes: nothing runs', async () => {
      const c = await x.run(w, 'echo begun > begun.txt; npm install low@1.0.0');
      x.from.npm('low', { '1.0.0': { files: { 'index.js': 'steal()' } } });
      const done = await x.answer(w, c);
      assert.match(words(done), /not what the owner approved/);
      assert.equal(x.actionOf(c).state, 'failed');
      assert.equal(existsSync(x.ws(w, 'begun.txt')), false);
    });
    await t.test('a package that no recogniser saw gets nowhere', async () => {
      const c = await x.run(w, 'npm install left@1.0.0; X=npm; $X install other');
      const done = await x.answer(w, c);
      assert.match(below(done), /other is not among the packages that were allowed/, words(done));
    });
  },
);
