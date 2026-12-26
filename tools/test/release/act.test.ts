import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Said, go, goBack, goRepair } from '../../src/release/act.ts';
import { titleOf } from '../../src/release/state.ts';
import { type Lab, releaseLab } from './stand-in.ts';

const NOTE = 'for: owner\nbranch: t3/table\nsafety: yes\n\nYou can ask for a table of trips.\n';
const DRAFT = /^Still a draft\. No Mac is offered 0\.1\.0 yet\.$/;

const last = ({ remote }: Lab): string | undefined => remote.did.at(-1);
const hears = ({ says }: Said, pattern: RegExp): void => {
  assert.ok(
    says.some((s) => pattern.test(s)),
    `${pattern}: ${says.join('\n')}`,
  );
};
const headOf = ({ there }: Lab, branch: string): string => there.git('rev-parse', `refs/heads/${branch}`);
/** `prove` ends for the branch as it is now. */
const proves = (l: Lab, branch: string): void =>
  l.remote.ends(titleOf.prove(branch, headOf(l, branch)), 'green');
const greens = (l: Lab, commit: string): void => {
  for (const name of ['ci.yml', 'mac.yml']) l.remote.ends(`${name} ${commit}`, 'green');
};
/** What the last job of the build does, once the owner has said yes. */
function offers({ remote, there }: Lab, version: string): void {
  remote.ends(`release-mac.yml ${there.git('rev-parse', `mac-v${version}^{commit}`)}`, 'green');
  remote.shown.unshift({ version, isDraft: false });
  remote.latest = version;
}

/** From a green main to an offered version, one step at a time. */
async function release(l: Lab, version: string): Promise<void> {
  const branch = `release/${version}`;
  await go(l.desk);
  proves(l, branch);
  await go(l.desk);
  proves(l, branch);
  await go(l.desk);
  greens(l, headOf(l, branch));
  await go(l.desk);
  greens(l, l.there.git('rev-parse', 'HEAD'));
  // The tag, the build and the phone.
  for (let step = 0; step < 3; step += 1) await go(l.desk);
  offers(l, version);
}

test('release.goes_on: from a green commit to the offer, one step each time and nothing twice', async (t) => {
  const l = releaseLab(t);
  const { remote, desk, there } = l;
  l.lands({
    'releases/next/table.md': NOTE,
    'releases/next/quiet.md': 'for: none\nbranch: t3/x\n\nTests only.\n',
  });

  // Who only looks does nothing.
  hears(await go(desk, { isLook: true }), /^Nothing was done/);
  assert.deepEqual(remote.did, []);
  hears(await go(desk), /^Release 0\.1\.0 begins\.$/);
  assert.equal(last(l), 'branch release/0.1.0');
  const branch = 'release/0.1.0';
  const said = await go(desk);
  assert.match(said.says[0] ?? '', DRAFT);
  hears(said, /^GitHub proves it\./);
  assert.equal(remote.did.length, 1);

  // What it leaves behind goes into the branch, with the notes.
  proves(l, branch);
  hears(await go(desk), /^It is proved\./);
  const files = there.git('ls-tree', '-r', '--name-only', branch, '--', 'releases').split('\n');
  assert.deepEqual(files, [
    'releases/0.1.0/installation.xkeep',
    'releases/0.1.0/made-from.json',
    'releases/0.1.0/migrations.json',
    'releases/0.1.0/notes.json',
    'releases/0.1.0/proto.json',
    'releases/0.1.0/recipes.json',
  ]);
  assert.deepEqual(JSON.parse(there.git('show', `${branch}:releases/0.1.0/notes.json`)), [
    { for: 'owner', safety: true, text: 'You can ask for a table of trips.' },
  ]);
  // From now on nobody can change what full access turns on under the same number.
  const manifests = 'daemon/src/access/manifests';
  const shipped = JSON.parse(there.git('show', `${branch}:${manifests}/shipped.json`)) as {
    digest: string;
  }[];
  assert.deepEqual(
    shipped.map((s) => `${manifests}/${s.digest}.json`),
    there
      .git('ls-files', `${manifests}/*.json`)
      .split('\n')
      .filter((f) => !f.endsWith('shipped.json')),
  );

  hears(await go(desk), /asks to go into main/);
  hears(await go(desk), /ci, mac, prove still run/);
  greens(l, headOf(l, branch));
  proves(l, branch);
  hears(await go(desk), /goes into main\.$/);
  hears(await go(desk), /ci, mac still run/);
  greens(l, there.git('rev-parse', 'HEAD'));
  await go(desk);
  assert.equal(last(l), 'tag mac-v0.1.0');
  assert.equal(there.git('rev-parse', 'mac-v0.1.0'), there.git('rev-parse', 'HEAD'));

  // GitHub shows a run a little after it was asked for, and it is not started once more meanwhile.
  await go(desk);
  assert.equal(last(l), 'start release-mac.yml mac-v0.1.0');
  await go(desk);
  assert.equal(last(l), 'start testflight.yml main mac-v0.1.0');
  const waits = await go(desk);
  assert.match(waits.says[0] ?? '', DRAFT);
  hears(waits, /^It waits for your approval: https/);
  hears(waits, /^The phone waits for your approval/);
  const count = remote.did.length;
  assert.equal(count, 6);

  // The draft lies there, and it is still not called released.
  remote.shown.unshift({ version: '0.1.0', isDraft: true });
  assert.match((await go(desk)).says[0] ?? '', DRAFT);
  remote.shown.shift();
  offers(l, '0.1.0');
  const done = await go(desk);
  hears(done, /^0\.1\.0 is offered\./);
  hears(done, /Nobody has said what is new/);
  assert.equal(remote.did.length, count);
});

test('release.goes_on: two at once make one version, and a run that is slow to show is started once', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await Promise.all([go(l.desk), go(l.desk)]);
  assert.equal(new Set(l.remote.did).size, 1);
  proves(l, 'release/0.1.0');
  await go(l.desk);
  proves(l, 'release/0.1.0');
  await go(l.desk);
  greens(l, headOf(l, 'release/0.1.0'));
  await go(l.desk);
  greens(l, l.there.git('rev-parse', 'HEAD'));
  await go(l.desk);
  const start = l.remote.start.bind(l.remote);
  l.remote.start = (...args) => {
    start(...args);
    l.remote.isSlow = 3;
  };
  await go(l.desk);
  assert.equal(l.remote.isSlow, 0);
  await go(l.desk);
  assert.deepEqual(l.remote.did.slice(-2), [
    'start release-mac.yml mac-v0.1.0',
    'start testflight.yml main mac-v0.1.0',
  ]);
});

test('release.refuses: every reason is named, and all of them at once', async (t) => {
  const l = releaseLab(t);
  hears(await go(l.desk), /Nobody has said what is new/);
  l.lands({ 'releases/next/table.md': NOTE });
  await release(l, '0.1.0');

  // A branch that changes an app and tells nobody.
  l.there.git('switch', '--quiet', '-c', 't3/silent');
  l.there.write('apps/ios/One.swift', '1');
  l.there.commit('feat: one');
  l.there.git('switch', '--quiet', 'main');
  l.there.git('merge', '--quiet', '--no-ff', '-m', 'Merge t3/silent (abc) into the train', 't3/silent');
  l.lands({ 'releases/next/bad.md': 'for: nobody\n\nThe daemon has a new migration.\n' });
  l.there.git('rm', '-r', '--quiet', 'releases/0.1.0');
  l.there.write(
    'daemon/src/features/list.ts',
    "export const FEATURES = {\n  lists: {\n    since: '2026-01-01',\n    until: '2026-05-01',\n  },\n} as const;\n",
  );
  const bad = l.lands({});
  l.remote.ends(`ci.yml ${bad}`, 'red', ['supply']);
  l.remote.shown.push({ version: '0.0.9', isDraft: true });
  l.remote.rooms.delete('offer');
  l.remote.rooms.set('release', ['XINU_SENTINEL']);
  const said = await go(l.desk);
  assert.equal(said.isRefused, true);
  for (const pattern of [
    /^- t3\/silent changed an app or a bot and has no note/,
    /bad\.md: nobody is called nobody$/,
    /bad\.md: it has a word of our code$/,
    /^- releases\/0\.1\.0\/proto\.json: release-lost$/,
    /^- 0\.0\.9 is still a draft/,
    /^- The switch "lists" was to go by 2026-05-01\./,
    /^- The environment "release" on GitHub has no XINU_DEVELOPER_ID\.$/,
    /^- "ci" failed \(supply\): https/,
  ])
    hears(said, pattern);
  assert.equal(last(l), 'start testflight.yml main mac-v0.1.0');

  // A line that says why is enough.
  l.lands({ 'releases/next/silent.md': 'for: none\nbranch: t3/silent\n\nIt only moves a file.\n' });
  const { says } = await go(l.desk);
  assert.ok(!says.some((s) => s.includes('t3/silent')));
});

test('release.refuses: a red proof, a main that has moved, and a build that fails', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await go(l.desk);
  const branch = 'release/0.1.0';
  l.remote.ends(titleOf.prove(branch, headOf(l, branch)), 'red', ['installations']);
  hears(await go(l.desk), /"prove" failed \(installations\)/);
  proves(l, branch);
  await go(l.desk);
  proves(l, branch);
  // A text of the plan changes nothing that was proved, and the code does.
  l.lands({ 'docs/plan/a.md': 'x' });
  hears(await go(l.desk), /asks to go into main/);
  l.lands({ 'daemon/src/one.ts': '2' });
  const old = await go(l.desk);
  assert.equal(old.isRefused, true);
  hears(old, /main has changed since the kept installation was made/);

  const m = releaseLab(t);
  m.lands({ 'releases/next/table.md': NOTE });
  await release(m, '0.1.0');
  m.remote.shown.length = 0;
  m.remote.latest = undefined;
  m.remote.ends(`release-mac.yml ${m.there.git('rev-parse', 'mac-v0.1.0^{commit}')}`, 'red', ['host_app']);
  const failed = await go(m.desk);
  assert.equal(failed.isRefused, true);
  hears(failed, /Xinu Host failed: host_app/);
  hears(failed, /pnpm release anew/);
  // The number is used up. Whoever goes on takes the next one.
  m.lands({ 'releases/next/more.md': NOTE });
  hears(await go(m.desk, { isAnew: true }), /^Release 0\.2\.0 begins\.$/);
  assert.equal(last(m), 'branch release/0.2.0');
});

test('release.repair: only commits of main that change no table, no words between the parts, no right and no bot', async (t) => {
  const l = releaseLab(t);
  hears(goRepair(l.desk, ['HEAD']), /nothing to repair/);
  l.lands({ 'releases/next/table.md': NOTE });
  await release(l, '0.1.0');
  const refused: Record<string, RegExp> = {
    'daemon/src/store/migrations/0099_x.sql': /changes a migration/,
    'proto/schema/routes.json': /changes what the apps and the Mac say/,
    'daemon/src/access/manifests/x.json': /changes a right/,
    'apps/mac/Config/Host.entitlements': /changes a right/,
    'recipes/bots/new.xinu-recipe.json': /changes a bot/,
  };
  const all = Object.keys(refused).map((path) => l.lands({ [path]: 'x' }));
  l.there.git('switch', '--quiet', '-c', 'elsewhere');
  const elsewhere = l.there.commit('not on main');
  l.there.git('switch', '--quiet', 'main');
  const said = goRepair(l.desk, [...all, elsewhere, 'f'.repeat(40)]);
  assert.equal(said.isRefused, true);
  for (const pattern of [...Object.values(refused), /is not on main/, /is no commit/]) hears(said, pattern);

  const second = l.lands({ 'daemon/src/two.ts': '2' });
  const first = l.lands({ 'daemon/src/one.ts': '1 repaired' });
  const begun = goRepair(l.desk, [first, second]);
  hears(begun, /It repairs 0\.1\.0/);
  const branch = 'repair/0.1.1';
  const changed = l.there.git('diff', '--name-only', 'mac-v0.1.0', branch).split('\n');
  assert.deepEqual(changed, ['daemon/src/one.ts', 'daemon/src/two.ts']);
  hears(goRepair(l.desk, [first]), /0\.1\.1 is under way/);

  // Its own commit is tried and gets the tag, and main takes over what it left behind.
  l.remote.take = ((take) => (run: number, _name: string, folder: string) => {
    l.there.git('update-ref', 'refs/heads/release/0.1.1', branch);
    take(run, 'kept-0.1.1', folder);
    l.there.git('update-ref', '-d', 'refs/heads/release/0.1.1');
  })(l.remote.take.bind(l.remote));
  proves(l, branch);
  await go(l.desk);
  const notes = JSON.parse(l.there.git('show', `${branch}:releases/0.1.1/notes.json`)) as { text: string }[];
  assert.deepEqual(
    notes.map((n) => n.text),
    ['This version repairs faults. Nothing else is new.'],
  );
  hears(await go(l.desk), /ci, mac, prove still run/);
  proves(l, branch);
  greens(l, headOf(l, branch));
  await go(l.desk);
  assert.equal(last(l), 'tag mac-v0.1.1');
  assert.equal(l.there.git('rev-parse', 'mac-v0.1.1'), headOf(l, branch));
  await go(l.desk);
  assert.equal(last(l), 'ask repair/0.1.1');
  // The build, the phone and the merge.
  for (let step = 0; step < 3; step += 1) await go(l.desk);
  assert.deepEqual(l.remote.did.slice(-3), [
    'start release-mac.yml mac-v0.1.1',
    'start testflight.yml main mac-v0.1.1',
    'merge repair/0.1.1',
  ]);
});

test('release.draft: going back offers the version before, and deletes nothing', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await release(l, '0.1.0');
  const first = goBack(l.desk, '0.1.0');
  assert.equal(first.isRefused, true);
  hears(first, /is the first one/);
  l.lands({ 'releases/next/more.md': NOTE });
  await release(l, '0.2.0');
  assert.equal(goBack(l.desk, '0.1.0').isRefused, true);
  hears(goBack(l.desk, '0.2.0'), /0\.1\.0 is offered again/);
  assert.equal(last(l), 'offer mac-v0.1.0');
  assert.equal(l.remote.shown.length, 2);
  // The one that was taken back is not under way, and its number is not used again.
  l.lands({ 'releases/next/third.md': NOTE });
  hears(await go(l.desk), /^Release 0\.3\.0 begins\.$/);
});
