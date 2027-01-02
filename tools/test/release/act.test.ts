import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type Said, go, goBack, goRepair } from '../../src/release/act.ts';
import { GitHubRemote } from '../../src/release/remote.ts';
import { type MadeFrom, MADE_FROM, digestOf, releasesIn } from '../../src/released/folder.ts';
import { buildable } from '../../src/released/versions.ts';
import { scratchRepo } from '../helpers.ts';
import { type Lab, releaseLab } from './stand-in.ts';

const noteOf = (what: string): string =>
  `for: owner\nbranch: t3/table\nsafety: yes\n\nYou can ask for a table of ${what}.\n`;
const NOTE = noteOf('trips');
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
  l.remote.ends(`prove.yml push ${branch} ${headOf(l, branch)}`, 'green');
/** So do `ci` and `mac`: for the request of a release, or for a push. */
const greens = (
  l: Lab,
  branch: string,
  by = branch.startsWith('release/') ? 'pull_request' : 'push',
): void => {
  for (const name of ['ci.yml', 'mac.yml'])
    l.remote.ends(`${name} ${by} ${branch} ${headOf(l, branch)}`, 'green');
};
const buildOf = (there: Lab['there'], version: string): string =>
  `release-mac.yml workflow_dispatch mac-v${version} ${there.git('rev-parse', `mac-v${version}^{commit}`)}`;
const offerOf = (there: Lab['there'], version: string): string =>
  buildOf(there, version).replace('release-mac.yml', 'release-offer.yml');
/** What the second workflow does, once the trials are handed in and the owner has said yes. */
function offers({ remote, there }: Lab, version: string): void {
  remote.ends(buildOf(there, version), 'green');
  publishes({ remote }, version);
  remote.ends(offerOf(there, version), 'green');
}
/** The desk copies the approved draft into the private list. */
function publishes({ remote }: Pick<Lab, 'remote'>, version: string): void {
  const draft = remote.shown.find((r) => r.version === version);
  if (draft === undefined) remote.shown.unshift({ version, isDraft: false });
  else draft.isDraft = false;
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
  greens(l, branch);
  await go(l.desk);
  greens(l, 'main');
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
  greens(l, branch);
  proves(l, branch);
  hears(await go(desk), /goes into main\.$/);
  hears(await go(desk), /ci, mac still run/);
  greens(l, 'main');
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
  remote.lays('0.1.0');
  assert.match((await go(desk)).says[0] ?? '', DRAFT);

  // It is signed, and from here on it is the owner's turn. The command starts nothing by itself.
  remote.ends(buildOf(there, '0.1.0'), 'green');
  const signed = await go(desk);
  assert.match(signed.says[0] ?? '', DRAFT);
  hears(signed, /waits for the trials by hand: docs\/operations\/drills\.md, drill 5/);
  hears(signed, /owner-setup\.sh mac-v0\.1\.0 finish <owner\/name> mac-v0\.1\.0$/);
  for (const [state, says] of [
    ['running', /^GitHub checks it with the trials by hand: https/],
    ['waits', /^Every check passed\. It waits for your word: https/],
    ['red', /^It was not offered: release_check\. Check the failed step: https/],
  ] as const) {
    remote.ends(offerOf(there, '0.1.0'), state, state === 'red' ? ['release_check'] : []);
    hears(await go(desk), says);
  }
  assert.equal(remote.did.length, count);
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
  greens(l, 'release/0.1.0');
  await go(l.desk);
  greens(l, 'main');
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
  // A request that GitHub has made one commit of, and one that was joined by its button.
  l.lands({ 'apps/ios/Two.swift': '1' }, 'feat: two (#12)');
  l.there.git('switch', '--quiet', '-c', 't3/plain');
  l.there.write('apps/ios/Three.swift', '1');
  l.there.commit('feat: three');
  l.there.git('switch', '--quiet', 'main');
  l.there.git('merge', '--quiet', '--no-ff', '-m', 'Merge pull request #13 from x/t3/plain', 't3/plain');
  l.lands({ 'releases/next/bad.md': 'for: nobody\n\nThe daemon has a new migration.\n' });
  l.there.git('rm', '-r', '--quiet', 'releases/0.1.0');
  l.there.write(
    'daemon/src/features/list.ts',
    "export const FEATURES = {\n  lists: {\n    since: '2026-01-01',\n    until: '2026-05-01',\n  },\n} as const;\n",
  );
  const bad = l.lands({});
  l.remote.ends(`ci.yml push main ${bad}`, 'red', ['supply']);
  l.remote.shown.push({ version: '0.0.9', isDraft: true });
  l.remote.rooms.delete('offer');
  l.remote.rooms.set('release', ['XINU_SENTINEL']);
  const said = await go(l.desk);
  assert.equal(said.isRefused, true);
  for (const pattern of [
    /^- t3\/silent changed an app or a bot and has no note/,
    /^- #12 changed an app or a bot and has no note/,
    /^- t3\/plain changed an app or a bot and has no note/,
    /bad\.md: nobody is called nobody$/,
    /bad\.md: it has a word of our code$/,
    /^- releases\/0\.1\.0\/proto\.json: release-lost$/,
    /^- 0\.0\.9 is still a draft/,
    /^- The switch "lists" was to go by 2026-05-01\./,
    /^- GitHub has no environment "offer"\./,
    /^- The environment "release" on GitHub has no XINU_DEVELOPER_ID\.$/,
    /^- "ci" failed \(supply\): https/,
  ])
    hears(said, pattern);
  assert.equal(last(l), 'start testflight.yml main mac-v0.1.0');

  // A line that says why is enough.
  for (const [i, name] of ['t3/silent', '#12', 't3/plain'].entries())
    l.lands({ [`releases/next/silent-${i}.md`]: `for: none\nbranch: ${name}\n\nIt only moves a file.\n` });
  const { says } = await go(l.desk);
  assert.ok(!says.some((s) => s.includes('has no note')), says.join('\n'));
});

test('release.refuses: a request answers for its own work alone, and one from elsewhere for all of it', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await release(l, '0.1.0');
  const { there } = l;
  const joins = (number: number, from: string, branch: string): void => {
    there.git('switch', '--quiet', 'main');
    there.git('merge', '--quiet', '--no-ff', '-m', `Merge pull request #${number} from ${from}`, branch);
  };
  // It has taken over what `main` got in the meantime, which has a name and a note of its own.
  there.git('switch', '--quiet', '-c', 't3/late');
  there.write('docs/late.md', '1');
  there.commit('docs: late');
  there.git('switch', '--quiet', 'main');
  l.lands({ 'apps/ios/Two.swift': '1' }, 'feat: two (#12)');
  there.git('switch', '--quiet', 't3/late');
  there.git('merge', '--quiet', '-m', "Merge branch 'main' into t3/late", 'main');
  joins(13, 'x/t3/late', 't3/late');
  l.lands({ 'releases/next/two.md': 'for: none\nbranch: #12\n\nIt only moves a file.\n' });
  // Anybody can call a branch of theirs so.
  there.git('switch', '--quiet', '-c', 'theirs');
  there.write('apps/ios/Four.swift', '1');
  there.commit('feat: four');
  joins(14, 'stranger/release/mine', 'theirs');
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  const { says, isRefused } = await go(l.desk);
  assert.equal(isRefused, true);
  const silent = says.filter((s) => s.includes('has no note'));
  assert.equal(silent.length, 1, says.join('\n'));
  assert.match(silent[0] ?? '', /^- release\/mine changed an app or a bot/);
});

test('release.refuses: a red proof, a main that has moved, and a build that fails', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await go(l.desk);
  const branch = 'release/0.1.0';
  l.remote.ends(`prove.yml push ${branch} ${headOf(l, branch)}`, 'red', ['installations']);
  hears(await go(l.desk), /"prove" failed \(installations\)/);
  proves(l, branch);
  await go(l.desk);
  proves(l, branch);
  // A text of the plan changes nothing that was proved, and the code does.
  l.lands({ 'docs/plan/a.md': 'x' });
  hears(await go(l.desk), /asks to go into main/);
  // An app, a package and the code: `prove` has seen none of them as it is now.
  for (const path of ['apps/ios/One.swift', 'pnpm-lock.yaml', 'daemon/src/two.ts']) {
    l.lands({ [path]: '2' });
    const old = await go(l.desk);
    assert.equal(old.isRefused, true);
    hears(old, /main has changed since the kept installation was made/);
    l.there.git('rm', '--quiet', path);
    l.lands({});
    hears(await go(l.desk), /still run/);
  }

  const m = releaseLab(t);
  m.lands({ 'releases/next/table.md': NOTE });
  await release(m, '0.1.0');
  m.remote.shown.length = 0;
  m.remote.latest = undefined;
  m.remote.forgets(offerOf(m.there, '0.1.0'));
  m.remote.ends(buildOf(m.there, '0.1.0'), 'red', ['host_app']);
  const failed = await go(m.desk);
  assert.equal(failed.isRefused, true);
  hears(failed, /Xinu Host failed: host_app/);
  hears(failed, /pnpm release anew/);
  // The number is used up. Whoever goes on takes the next one.
  m.lands({ 'releases/next/more.md': noteOf('rooms') });
  hears(await go(m.desk, { isAnew: true }), /^Release 0\.2\.0 begins\.$/);
  assert.equal(last(m), 'branch release/0.2.0');
});

/** As far as the request to go into main. */
async function asks(l: Lab, branch: string): Promise<void> {
  await go(l.desk);
  proves(l, branch);
  await go(l.desk);
  proves(l, branch);
  await go(l.desk);
  assert.equal(last(l), `ask ${branch}`);
}
const closes = ({ remote }: Lab, branch: string): void => {
  const pull = remote.pulls.get(branch) ?? assert.fail(branch);
  remote.pulls.set(branch, { ...pull, state: 'closed' });
};

test('release.goes_on: what the act tells the owner to do leads on, also under the same number', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  const branch = 'release/0.1.0';
  await asks(l, branch);
  // Nobody tries much in a draft, and it is green.
  const pull = l.remote.pulls.get(branch) ?? assert.fail();
  l.remote.pulls.set(branch, { ...pull, isDraft: true });
  greens(l, branch);
  const draft = await go(l.desk);
  assert.equal(draft.isRefused, true);
  hears(draft, /is a draft, and in a draft next to nothing is tried/);
  l.remote.pulls.set(branch, pull);

  l.lands({ 'daemon/src/one.ts': '2' });
  hears(await go(l.desk), /^Close the request .*, delete release\/0\.1\.0, and begin again\.$/);
  closes(l, branch);
  l.there.git('branch', '-D', '--quiet', branch);
  await asks(l, branch);
  assert.equal(l.remote.did.filter((d) => d === `ask ${branch}`).length, 2);
  greens(l, branch);
  hears(await go(l.desk), /goes into main\.$/);

  // One that somebody closed without beginning again is still named.
  const m = releaseLab(t);
  m.lands({ 'releases/next/table.md': NOTE });
  await asks(m, branch);
  closes(m, branch);
  hears(await go(m.desk), /^Somebody closed /);
});

test('release.refuses: a new number while the version can still go on, and nothing else is done instead', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  const branch = 'release/0.1.0';
  const stages = [
    ...[() => undefined, () => proves(l, branch), () => proves(l, branch)],
    // To the request, into main, the tag, the build and the phone.
    ...[() => greens(l, branch), () => greens(l, 'main')],
    ...[() => undefined, () => undefined, () => undefined],
  ];
  for (const ends of stages) {
    await go(l.desk);
    ends();
    const before = [...l.remote.did];
    const at = l.there.git('for-each-ref');
    const said = await go(l.desk, { isAnew: true });
    assert.equal(said.isRefused, true);
    hears(said, /^0\.1\.0 is not left: /);
    assert.deepEqual([l.remote.did, l.there.git('for-each-ref')], [before, at]);
  }
  assert.equal(last(l), 'start testflight.yml main mac-v0.1.0');
});

test('release.refuses: files that the commit does not give, also when their digests fit each other', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await go(l.desk);
  const branch = 'release/0.1.0';
  proves(l, branch);
  const at = headOf(l, branch);
  const take = l.remote.take.bind(l.remote);
  const brings = (changes: (from: MadeFrom, file: (name: string) => string) => void): void => {
    l.remote.take = (run, name, folder) => {
      take(run, name, folder);
      const file = (its: string): string => join(folder, its);
      const from = JSON.parse(readFileSync(file(MADE_FROM), 'utf8')) as MadeFrom;
      changes(from, file);
      writeFileSync(file(MADE_FROM), `${JSON.stringify(from, null, 1)}\n`);
    };
  };
  for (const name of ['proto.json', 'migrations.json', 'recipes.json']) {
    brings((from, file) => {
      writeFileSync(file(name), '[]\n');
      from.files[name] = digestOf('[]\n');
    });
    await assert.rejects(
      go(l.desk),
      new RegExp(`^Error: ${name.replace('.', '\\.')} from GitHub is not what`),
    );
  }
  brings((from) => {
    from.sources['daemon/src'] = digestOf('');
  });
  await assert.rejects(go(l.desk), /made-from\.json from GitHub is not what/);
  brings((from) => {
    from.commit = 'f'.repeat(40);
  });
  await assert.rejects(go(l.desk), /made-from\.json from GitHub is not what/);
  assert.equal(headOf(l, branch), at);
  l.remote.take = take;
  hears(await go(l.desk), /^It is proved\./);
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
  proves(l, branch);
  await go(l.desk);
  const notes = JSON.parse(l.there.git('show', `${branch}:releases/0.1.1/notes.json`)) as { text: string }[];
  assert.deepEqual(
    notes.map((n) => n.text),
    ['This version repairs faults. Nothing else is new.'],
  );
  hears(await go(l.desk), /ci, mac, prove still run/);
  proves(l, branch);
  // Only what ran for the push of it counts, and not a request with the same commit.
  greens(l, branch, 'pull_request');
  hears(await go(l.desk), /ci, mac still run/);
  greens(l, branch);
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
  assert.equal(first.isRefused, false);
  hears(first, /No version is offered/);
  assert.equal(l.remote.offered(), undefined);
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  hears(await go(l.desk), /^Release 0\.2\.0 begins\.$/);
});

test('release.withdraw: the version before returns when there is one', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await release(l, '0.1.0');
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  await release(l, '0.2.0');
  assert.equal(goBack(l.desk, '0.1.0').isRefused, true);
  const back = goBack(l.desk, '0.2.0');
  hears(back, /0\.1\.0 is offered again/);
  // The number of a repair is lower than the one that such a Mac has, and a Mac takes only a higher one.
  hears(
    back,
    /goes back by its own page "Update", or waits for the next usual release\. A repair of 0\.1\.0/,
  );
  assert.equal(last(l), 'offer mac-v0.1.0');
  assert.equal(l.remote.shown.length, 2);
  // The one that was taken back is not under way, and its number is not used again.
  l.lands({ 'releases/next/third.md': noteOf('plants') });
  hears(await go(l.desk), /^Release 0\.3\.0 begins\.$/);
});

test('release.withdraw: a fresh checkout skips a withdrawn version even with a green offer', (t) => {
  const l = releaseLab(t);
  for (const version of ['0.1.0', '0.2.0']) {
    l.there.git('tag', `mac-v${version}`);
    offers(l, version);
  }
  hears(goBack(l.desk, '0.2.0'), /0\.1\.0 is offered again/);
  l.there.git('tag', 'mac-v0.3.0');
  offers(l, '0.3.0');
  const fresh = scratchRepo(t);
  fresh.git('remote', 'add', 'origin', l.there.dir);
  hears(goBack({ ...l.desk, repo: fresh.dir }, '0.3.0'), /0\.1\.0 is offered again/);
  assert.equal(l.remote.latest, '0.1.0');
});

for (const command of ['state', 'release', 'anew', 'repair']) {
  test(`release.withdraw: ${command} directs a fresh checkout to retry withdrawal`, async (t) => {
    const l = releaseLab(t);
    for (const version of ['0.1.0', '0.2.0']) {
      l.lands({ [`releases/${version}/made-from.json`]: '{}' });
      l.there.git('tag', `mac-v${version}`);
      offers(l, version);
    }
    const fix = l.lands({ 'daemon/src/one.ts': '1 repaired', 'releases/next/table.md': NOTE });
    // The rename succeeded, but GitHub still points latest at the same release.
    const marked = l.remote.shown.find((r) => r.version === '0.2.0') ?? assert.fail();
    marked.isWithdrawn = true;
    const fresh = scratchRepo(t);
    fresh.git('remote', 'add', 'origin', l.there.dir);
    const desk = { ...l.desk, repo: fresh.dir };
    const said =
      command === 'repair'
        ? goRepair(desk, [fix])
        : await go(desk, { isLook: command === 'state', isAnew: command === 'anew' });
    hears(said, /pnpm release withdraw 0\.2\.0/);
    assert.equal(said.isRefused, true);
    assert.deepEqual(l.remote.did, []);
    assert.equal(l.there.git('branch', '--list', 'repair/*', 'release/*'), '');
    hears(goBack(desk, '0.2.0'), /0\.1\.0 is offered again/);
    hears(goRepair(desk, [fix]), /It repairs 0\.1\.0/);
  });
}

test('release.withdraw: a private version needs a successful readback of its own tag and commit', (t) => {
  const l = releaseLab(t);
  for (const version of ['0.1.0', '0.2.0', '0.3.0']) {
    l.there.git('tag', `mac-v${version}`);
    offers(l, version);
  }
  l.remote.forgets(offerOf(l.there, '0.2.0'));
  l.remote.ends(offerOf(l.there, '0.2.0'), 'red', ['offer']);
  hears(goBack(l.desk, '0.3.0'), /0\.1\.0 is offered again/);
  assert.equal(l.remote.latest, '0.1.0');
});

/** From the branch of a repair to its two builds. */
async function repairs(l: Lab, version: string): Promise<void> {
  const branch = `repair/${version}`;
  proves(l, branch);
  await go(l.desk);
  proves(l, branch);
  greens(l, branch);
  // The tag, the request, the build and the phone.
  for (let step = 0; step < 4; step += 1) await go(l.desk);
  assert.equal(last(l), `start testflight.yml main mac-v${version}`);
}
const startsOf = ({ remote }: Lab, workflow: string): number =>
  remote.did.filter((d) => d.startsWith(`start ${workflow}`)).length;

test('release.repair: of the version that is offered again, while a newer one is withdrawn', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await release(l, '0.1.0');
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  await release(l, '0.2.0');
  goBack(l.desk, '0.2.0');
  const fix = l.lands({ 'daemon/src/one.ts': '1 repaired' });
  hears(goRepair(l.desk, [fix]), /It repairs 0\.1\.0/);
  const next = await go(l.desk);
  assert.equal(next.says[0], 'Still a draft. No Mac is offered 0.1.1 yet.');
  hears(next, /^GitHub proves it\./);
  await repairs(l, '0.1.1');
  await go(l.desk);
  assert.equal(last(l), 'merge repair/0.1.1');

  // It cannot be built either, so the next number goes on and nothing older comes back.
  l.remote.ends(buildOf(l.there, '0.1.1'), 'red', ['host_app']);
  hears(await go(l.desk), /Xinu Host failed: host_app/);
  l.lands({ 'releases/next/third.md': noteOf('plants') });
  hears(await go(l.desk, { isAnew: true }), /^Release 0\.3\.0 begins\.$/);
  assert.equal((await go(l.desk)).says[0], 'Still a draft. No Mac is offered 0.3.0 yet.');
});

test('release.repair: while a newer version can never be built, and what it told is not told again', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await release(l, '0.1.0');
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  await release(l, '0.2.0');
  l.remote.shown.shift();
  l.remote.latest = '0.1.0';
  const fix = l.lands({
    'daemon/src/one.ts': '1 repaired',
    'releases/next/fix.md': 'for: owner\n\nA table no longer loses its last row.\n',
  });
  l.remote.forgets(offerOf(l.there, '0.2.0'));
  l.remote.lays('0.2.0');
  hears(goRepair(l.desk, [fix]), /0\.2\.0 is under way/);
  // A build that fails while it signs lays no draft.
  l.remote.shown.shift();
  l.remote.ends(buildOf(l.there, '0.2.0'), 'red', ['host_app']);
  hears(goRepair(l.desk, [fix]), /It repairs 0\.1\.0/);
  await repairs(l, '0.1.1');
  const told = JSON.parse(l.there.git('show', 'mac-v0.1.1:releases/0.1.1/notes.json')) as unknown;
  assert.deepEqual(told, [{ for: 'owner', text: 'A table no longer loses its last row.' }]);
  await go(l.desk);
  assert.equal(last(l), 'merge repair/0.1.1');
  offers(l, '0.1.1');
  // Its note still lies on main. Nobody is told the same twice.
  assert.ok(l.there.git('ls-files', 'releases/next').includes('fix.md'));
  assert.equal((await go(l.desk)).says[0], 'Still a draft. No Mac is offered 0.2.0 yet.');
  hears(await go(l.desk, { isAnew: true }), /Nobody has said what is new/);
});

/** Signed, with its draft, and the trials are handed in. */
async function signed(l: Lab, version: string, offer?: 'running' | 'waits' | 'red'): Promise<void> {
  await release(l, version);
  const { remote, there } = l;
  remote.shown.shift();
  remote.latest = remote.shown.find((r) => !r.isDraft)?.version;
  remote.lays(version);
  remote.forgets(offerOf(there, version));
  if (offer !== undefined)
    remote.ends(offerOf(there, version), offer, offer === 'red' ? ['release_check'] : []);
}

test('release.anew: a signed version whose offer has failed is let go of, and its draft is never offered', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await signed(l, '0.1.0', 'red');
  hears(await go(l.desk), /let go of this version: pnpm release anew/);
  // Who only looks lets go of nothing.
  await go(l.desk, { isLook: true });
  const said = await go(l.desk, { isAnew: true });
  assert.equal(said.isRefused, false);
  hears(said, /^0\.1\.0 is let go of\. Nobody was offered it/);
  assert.equal(last(l), 'end mac-v0.1.0');
  assert.deepEqual(l.remote.shown, [{ version: '0.1.0', isDraft: true, isEnded: true }]);

  // It stands in nobody's way, and the next one has a number of its own.
  const { says } = await go(l.desk);
  assert.ok(!says.some((s) => s.includes('0.1.0')), says.join('\n'));
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  hears(await go(l.desk), /^Release 0\.2\.0 begins\.$/);
  assert.equal(l.remote.did.filter((d) => d.startsWith('end ')).length, 1);
  assert.equal((await go(l.desk)).says[0], 'Still a draft. No Mac is offered 0.2.0 yet.');
});

test('release.anew: a fault that the trials find lets go too, and nothing older comes back', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await signed(l, '0.1.0');
  await go(l.desk, { isAnew: true });
  assert.equal(last(l), 'end mac-v0.1.0');
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  await signed(l, '0.2.0', 'red');
  await go(l.desk, { isAnew: true });
  assert.equal(last(l), 'end mac-v0.2.0');
  l.lands({ 'releases/next/third.md': noteOf('plants') });
  hears(await go(l.desk), /^Release 0\.3\.0 begins\.$/);
});

test('release.anew: nothing is let go of while its offer goes on, or once the private copy is offered', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  for (const state of ['running', 'waits'] as const) {
    const m = releaseLab(t);
    m.lands({ 'releases/next/table.md': NOTE });
    await signed(m, '0.1.0', state);
    const said = await go(m.desk, { isAnew: true });
    assert.equal(said.isRefused, true);
    hears(said, /^0\.1\.0 is not left while its offer is under way: https/);
    hears(said, /^Stop that run on GitHub first/);
    assert.ok(!m.remote.did.includes('end mac-v0.1.0'));
  }
  await release(l, '0.1.0');
  hears(await go(l.desk, { isAnew: true }), /Nobody has said what is new/);
  assert.ok(!l.remote.did.includes('end mac-v0.1.0'));
});

test('release.anew: a rerun on an older offer stops the command, even on the next page', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await signed(l, '0.1.0', 'red');
  const run = l.remote.run.bind(l.remote);
  const offer = {
    ...{ event: 'workflow_dispatch', head_repository: { full_name: 'x/bot' }, head_branch: 'mac-v0.1.0' },
    head_sha: l.there.git('rev-parse', 'mac-v0.1.0'),
    html_url: 'https://example.com/1',
  };
  for (const status of ['waiting', 'in_progress']) {
    const newer = Array.from({ length: status === 'waiting' ? 1 : 100 }, (_, i) => ({
      ...offer,
      id: i + 2,
      status: 'completed',
      conclusion: 'failure',
    }));
    const older = { ...offer, id: 1, status, conclusion: null };
    const github = new GitHubRemote((args) => {
      const path = args[1] ?? '';
      if (path.includes('/jobs?')) return JSON.stringify({ jobs: [] });
      assert.match(path, /workflows\/release-offer\.yml\/runs\?/);
      const page = new URLSearchParams(path.split('?')[1]).get('page');
      const first = newer.length === 100 ? newer : [...newer, older];
      return JSON.stringify({ total_count: newer.length + 1, workflow_runs: page === '2' ? [older] : first });
    }, 'x/bot');
    l.remote.run = (workflow, wanted) =>
      workflow === 'release-offer.yml' ? github.run(workflow, wanted) : run(workflow, wanted);
    const said = await go(l.desk, { isAnew: true });
    assert.equal(said.isRefused, true);
    hears(said, /offer is under way: https:\/\/example.com\/1/);
    assert.ok(!l.remote.did.includes('end mac-v0.1.0'));
  }
});

test('release.anew: tagged drafts keep upgrade data without taking a predecessor slot', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await release(l, '0.1.0');
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  await signed(l, '0.2.0', 'red');
  hears(await go(l.desk, { isAnew: true }), /is let go of/);
  l.lands({ 'releases/next/third.md': noteOf('plants') });
  await release(l, '0.3.0');
  const tags = new Set(l.remote.releases().flatMap((r) => (r.isDraft ? [] : [`mac-v${r.version}`])));
  assert.deepEqual(releasesIn(l.there.dir), ['0.3.0', '0.2.0', '0.1.0']);
  assert.deepEqual(buildable(l.there.dir, tags), ['0.3.0', '0.1.0']);
});

test('release.anew: a draft that somebody has deleted holds up neither a repair nor the next version', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await release(l, '0.1.0');
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  await signed(l, '0.2.0', 'red');
  const fix = l.lands({ 'daemon/src/one.ts': '1 repaired', 'releases/next/third.md': noteOf('plants') });
  hears(goRepair(l.desk, [fix]), /0\.2\.0 is under way\. Offer it first, or let go of it: pnpm release anew/);
  l.remote.shown.shift();
  const gone = await go(l.desk);
  assert.equal(gone.isRefused, true);
  hears(gone, /its draft is gone from GitHub/);
  hears(await go(l.desk, { isAnew: true, isLook: true }), /^Release 0\.3\.0 begins\.$/);
  hears(goRepair(l.desk, [l.lands({ 'daemon/src/two.ts': '2' })]), /It repairs 0\.1\.0/);
});

test('release.proven: a version that was copied without approval is called so until it was', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await signed(l, '0.1.0');
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  const { remote, desk, there } = l;
  publishes(l, '0.1.0');
  const count = remote.did.length;
  const NOT_PROVEN =
    /^0\.1\.0 is in the private list but its approval is unconfirmed: nobody has seen yet that a Mac gets it\.$/;
  hears(await go(desk), /No run of the offer is known\. Hand in the trials: scripts\/owner-setup\.sh/);
  remote.ends(offerOf(there, '0.1.0'), 'running');
  const runs = await go(desk);
  assert.deepEqual([runs.isRefused, NOT_PROVEN.test(runs.says[0] ?? '')], [false, true]);
  remote.ends(offerOf(there, '0.1.0'), 'red', ['offer']);
  for (const o of [{}, { isAnew: true }, { isLook: true }]) {
    const said = await go(desk, o);
    assert.equal(said.isRefused, true);
    assert.match(said.says[0] ?? '', NOT_PROVEN);
    hears(said, /^Failed: offer\. Start the failed jobs again: https/);
    hears(said, /pnpm release withdraw 0\.1\.0$/);
  }
  hears(
    goRepair(desk, [there.git('rev-parse', 'HEAD')]),
    /0\.1\.0 is in the private list but its approval is unconfirmed/,
  );
  // GitHub may not call it the newest yet.
  remote.latest = undefined;
  assert.match((await go(desk)).says[0] ?? '', NOT_PROVEN);
  remote.latest = '0.1.0';
  assert.equal(remote.did.length, count);

  // Once it was read back it stays so, also when a later run of the same workflow fails.
  remote.ends(offerOf(there, '0.1.0'), 'green');
  remote.ends(offerOf(there, '0.1.0'), 'red', ['release_check']);
  const done = await go(desk);
  hears(done, /^0\.1\.0 is offered\./);
  hears(done, /^Release 0\.2\.0 begins\.$/);
});

test('release.proven: one that was not proven can be taken back, and holds nothing up then', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await release(l, '0.1.0');
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  await signed(l, '0.2.0');
  publishes(l, '0.2.0');
  // GitHub shows it, and still offers the one before.
  l.remote.latest = '0.1.0';
  l.remote.ends(offerOf(l.there, '0.2.0'), 'running');
  assert.match(
    (await go(l.desk)).says[0] ?? '',
    /^0\.2\.0 is in the private list but its approval is unconfirmed/,
  );
  l.remote.latest = '0.2.0';
  l.remote.ends(offerOf(l.there, '0.2.0'), 'red', ['offer']);
  assert.match(
    (await go(l.desk)).says[0] ?? '',
    /^0\.2\.0 is in the private list but its approval is unconfirmed/,
  );
  hears(goBack(l.desk, '0.2.0'), /0\.1\.0 is offered again/);
  l.lands({ 'releases/next/third.md': noteOf('plants') });
  hears(await go(l.desk), /^Release 0\.3\.0 begins\.$/);
});

test('release.anew: a version that main has overtaken is kept, and no later proof asks for its program', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  const branch = 'release/0.1.0';
  await asks(l, branch);
  greens(l, branch);
  const merge = l.remote.merge.bind(l.remote);
  l.remote.merge = (...args) => {
    l.lands({ 'daemon/src/one.ts': 'in the last moment' });
    merge(...args);
  };
  hears(await go(l.desk), /goes into main\.$/);
  l.remote.merge = merge;
  greens(l, 'main');
  const late = await go(l.desk);
  assert.equal(late.isRefused, true);
  hears(late, /^main changed in the moment/);
  l.lands({ 'releases/next/more.md': noteOf('rooms') });
  hears(await go(l.desk, { isAnew: true }), /^Release 0\.2\.0 begins\.$/);
  const tags = new Set(['mac-v0.1.0', 'mac-v0.2.0']);
  assert.deepEqual([releasesIn(l.there.dir), buildable(l.there.dir, tags)], [['0.1.0'], []]);
  await release(l, '0.2.0');
  assert.deepEqual([releasesIn(l.there.dir), buildable(l.there.dir, tags)], [['0.2.0', '0.1.0'], ['0.2.0']]);
});

test('release.refuses: a tag that somebody made by hand, and a merge whose commit nobody knows', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  l.there.git('tag', 'mac-v0.2.0');
  const said = await go(l.desk);
  assert.equal(said.isRefused, true);
  hears(said, /^mac-v0\.2\.0 names [0-9a-f]{12}, and that is not the commit that was proved/);
  assert.deepEqual(l.remote.did, []);
  // Once it is gone at GitHub it is gone, whatever this clone has seen.
  l.there.git('tag', '--delete', 'mac-v0.2.0');
  const branch = 'release/0.1.0';
  await asks(l, branch);
  greens(l, branch);
  await go(l.desk);
  const pull = l.remote.pulls.get(branch) ?? assert.fail();
  l.remote.pulls.set(branch, { ...pull, merged: undefined as unknown as string });
  const unknown = await go(l.desk);
  assert.equal(unknown.isRefused, true);
  hears(unknown, /^GitHub does not say which commit of main came from/);
  assert.equal(last(l), `merge ${branch}`);

  // Also one that is moved after the proof.
  l.remote.pulls.set(branch, pull);
  greens(l, 'main');
  await go(l.desk);
  assert.equal(last(l), 'tag mac-v0.1.0');
  const other = l.lands({ 'daemon/src/one.ts': '2' });
  l.there.git('tag', '--force', 'mac-v0.1.0', other);
  assert.equal((await go(l.desk)).isRefused, true);
  assert.equal(last(l), 'tag mac-v0.1.0');
});

test('release.refuses: a tag that somebody made by hand on a repair that is proved and not yet tried', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await release(l, '0.1.0');
  goRepair(l.desk, [l.lands({ 'daemon/src/one.ts': '1 repaired' })]);
  const branch = 'repair/0.1.1';
  proves(l, branch);
  await go(l.desk);
  proves(l, branch);
  l.there.git('tag', 'mac-v0.1.1', headOf(l, branch));
  const before = l.remote.did.length;
  const said = await go(l.desk);
  assert.equal(said.isRefused, true);
  hears(said, /^mac-v0\.1\.1 names [0-9a-f]{12}, and that is not the commit that was proved/);
  assert.equal(l.remote.did.length, before);
  // Once everything is green it is the tag that the act itself would make.
  greens(l, branch);
  await go(l.desk);
  assert.equal(last(l), `ask ${branch}`);
});

test('release.goes_on: one that ended right after it had started a build starts no second one', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  const branch = 'release/0.1.0';
  await asks(l, branch);
  greens(l, branch);
  await go(l.desk);
  greens(l, 'main');
  await go(l.desk);
  const start = l.remote.start.bind(l.remote);
  l.remote.start = (...args) => {
    start(...args);
    throw new Error('the lid was closed');
  };
  await assert.rejects(go(l.desk), /the lid was closed/);
  l.remote.start = start;
  // GitHub names the run a moment after the next act has looked.
  const run = l.remote.run.bind(l.remote);
  let looks = 0;
  l.remote.run = (workflow, its) => {
    if (workflow === 'release-mac.yml') looks += 1;
    return workflow === 'release-mac.yml' && looks === 1 ? undefined : run(workflow, its);
  };
  await go(l.desk);
  assert.equal(looks, 2);
  assert.equal(startsOf(l, 'release-mac.yml'), 1);
});

test('only the green approval on the tagged commit lets the desk deliver the draft', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await signed(l, '0.1.0', 'waits');
  const run = offerOf(l.there, '0.1.0');
  await go(l.desk);
  assert.equal(l.remote.latest, undefined);
  l.remote.ends(run, 'green');
  await go(l.desk, { isLook: true });
  assert.equal(l.remote.latest, undefined);
  hears(await go(l.desk), /is offered privately/);
  assert.equal(l.remote.latest, '0.1.0');
  assert.ok(last(l)?.startsWith('deliver 0.1.0 ' + l.there.git('rev-parse', 'mac-v0.1.0') + ' '));
});

test('the operator can abandon an approved draft before delivery', async (t) => {
  const l = releaseLab(t);
  l.lands({ 'releases/next/table.md': NOTE });
  await signed(l, '0.1.0');
  l.remote.ends(offerOf(l.there, '0.1.0'), 'green');
  hears(await go(l.desk, { isAnew: true }), /is let go of/);
  assert.equal(l.remote.offered(), undefined);
  assert.equal(last(l), 'end mac-v0.1.0');
});
