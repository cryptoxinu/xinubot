import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { draftOfFiles } from '../../src/bots/file-proposals.ts';
import { DiskSkills } from '../../src/skills/disk-source.ts';
import type { SkillOrigin } from '../../src/skills/types.ts';
import { rest } from '../support/engine-start.ts';
import {
  type SkillsTest,
  digestOfFiles,
  putFiles,
  skillText,
  skillsStart,
  tempFolder,
} from '../support/skills-start.ts';
import { codeIs } from '../support/temp-store.ts';

const ORIGINS: SkillOrigin[] = ['bot', 'shared', 'builtin', 'external', 'plugin'];
const named = async (x: SkillsTest, bot = 'primary', space = 'work'): Promise<string[]> =>
  (await x.library.listFor(bot, space)).map((s) => s.qualifiedName);
const why = async (x: SkillsTest, name: string, bot = 'primary'): Promise<string | undefined> =>
  (await x.library.states(bot, 'work')).find((s) => s.qualifiedName === name)?.reason;

test('precedence: of each pair of sources the first one has the plain name, and the other its whole name', async (t) => {
  const pairs = ORIGINS.flatMap((a, i) => ORIGINS.slice(i + 1).map((b) => [a, b] as const));
  assert.equal(pairs.length, 10);
  const nameOf = (a: string, b: string): string => `${a}-${b}`;
  const of = (o: SkillOrigin): string[] => pairs.filter((p) => p.includes(o)).map(([a, b]) => nameOf(a, b));
  const filesOf = (o: string, name: string) => ({ 'SKILL.md': skillText(name, `From ${o}.`, `I am ${o}.`) });
  const x = await skillsStart(t, {
    shipped: Object.fromEntries(of('builtin').map((n) => [n, filesOf('builtin', n)])),
  });
  for (const n of of('bot')) await x.save('bots/primary/skills', n, filesOf('bot', n));
  for (const n of of('shared')) await x.save('skills', n, filesOf('shared', n));
  for (const n of of('external')) {
    const files = filesOf('external', n);
    x.external(`ext-${n}`, files);
    await x.set(`skill:ext-${n}:${n}`, {
      enabled: true,
      digest: digestOfFiles(files),
      scripts: {},
      bots: [],
    });
  }
  // What a plug-in brings comes from L28b through this seam.
  const places = of('plugin').map((n) => ({ path: join(tempFolder(t), n), source: `plug-${n}`, n }));
  for (const { path, n } of places) putFiles(path, filesOf('plugin', n));
  x.library.addSource(new DiskSkills('plugin', () => places));
  for (const { source, n } of places) {
    const digest = digestOfFiles(filesOf('plugin', n));
    await x.set(`skill:${source}:${n}`, { enabled: true, digest, scripts: {}, bots: [] });
  }
  const list = await x.library.listFor('primary', 'work');
  const w = await x.atWork();
  for (const [a, b] of pairs) {
    const name = nameOf(a, b);
    assert.equal(list.find((s) => s.name === name)?.origin, a, name);
    const other = (await x.library.states('primary', 'work')).filter((s) =>
      s.qualifiedName.endsWith(`:${name}`),
    );
    assert.equal(other.length, 2, name);
    assert.match(JSON.stringify(await x.load(w, name)), new RegExp(`I am ${a}\\.`));
    const whole = other[1]?.qualifiedName ?? '';
    assert.match(JSON.stringify(await x.load(w, whole)), new RegExp(`I am ${b}\\.`), whole);
  }
});

test('discovery: bot, space, a switch in the file and a broken folder', async (t) => {
  const x = await skillsStart(t, { shipped: { ships: { 'SKILL.md': skillText('ships') } } });
  await x.made('ada', { spaces: ['work', 'personal'] });
  await x.save('bots/ada/skills', 'hers');
  await x.save('skills', 'ours');
  const inWork = 'metadata:\n  xinu-spaces: work\n';
  await x.save('skills', 'office', { 'SKILL.md': skillText('office', 'x', '', inWork) });
  await x.save('skills', 'sleeping', {
    'SKILL.md': skillText('sleeping', 'x', '', 'metadata:\n  xinu-enabled: "false"\n'),
  });
  await x.save('skills', 'broken', { 'SKILL.md': 'How.\n' });
  await x.save('skills', 'other-name', { 'SKILL.md': skillText('another') });
  await x.save('skills', 'empty', { 'notes.md': 'x\n' });
  assert.deepEqual(await named(x, 'ada'), ['bot:hers', 'shared:office', 'shared:ours', 'builtin:ships']);
  assert.deepEqual(await named(x, 'ada', 'personal'), ['bot:hers', 'shared:ours', 'builtin:ships']);
  assert.deepEqual(await named(x), ['shared:office', 'shared:ours', 'builtin:ships']);
  assert.match((await why(x, 'shared:sleeping')) ?? '', /has not switched it on/);
  assert.match((await why(x, 'shared:broken')) ?? '', /does not begin with a name/);
  assert.match((await why(x, 'shared:other-name')) ?? '', /not that of its folder/);
  assert.match((await why(x, 'shared:empty')) ?? '', /does not begin with a name/);

  // Elsewhere a skill of one space is not there at all: no name of it is said (SEC: a space tells the others nothing).
  await assert.rejects(x.library.resolve('ada', 'personal', 'office'), /there is no skill "office"/);
  const elsewhere = JSON.stringify(await x.library.states('ada', 'personal'));
  assert.ok(!elsewhere.includes('office') && elsewhere.includes('shared:sleeping'), elsewhere);
  await assert.rejects(x.library.show('ada', 'personal', 'shared:office'), codeIs('not_found'));
  await assert.rejects(x.library.resolve('primary', 'work', 'hers'), codeIs('not_found'));
  await assert.rejects(x.library.resolve('ada', 'work', 'offce'), /Perhaps office/);
  assert.equal((await x.library.resolve('ada', 'work', '/Ours')).qualifiedName, 'shared:ours');
  // An edit on the disk is a proposal first, and one that was taken back is gone.
  x.write('skills/ours/SKILL.md', skillText('ours', 'Written by some program.'));
  assert.equal((await x.library.resolve('ada', 'work', 'ours')).line, 'Does ours.');
  await x.clock.advance(61_000);
  await rest();
  const [edit] = x.proposals();
  assert.ok(edit !== undefined, 'the edit waits for the owner');
  await x.port('homeRepo').revert(x.commitOf('skills/ours/SKILL.md'), { kind: 'system', job: 'test' });
  assert.ok(!(await named(x)).includes('shared:ours'));
});

test('proposals: a skill that a bot proposed is on when the owner takes it; words of a stranger stay marked', async (t) => {
  const x = await skillsStart(t);
  await x.made('ada');
  await x.save('skills', 'ours');
  const propose = (name: string, tainted: boolean): string =>
    x.tx((t) =>
      x.port('proposals').queue(t, {
        ...{ kind: 'skill', origin: 'agent', tainted, source: { bot: 'ada' } },
        ...draftOfFiles(t, { home: x.port('homeRepo'), roster: x.port('roster') }, [
          { path: `bots/ada/skills/${name}/SKILL.md`, text: skillText(name) },
        ]),
      }),
    );
  const [own, strange] = [propose('packing', false), propose('told-by-a-page', true)];
  assert.deepEqual(await named(x, 'ada'), ['shared:ours']);
  await x.accept(own);
  await x.accept(strange);
  // The owner saw all of an edit on the disk, so it is theirs once they took it (L11, rule 4).
  x.write('skills/ours/SKILL.md', skillText('ours', 'Written on the disk.'));
  await x.clock.advance(61_000);
  await rest();
  await x.accept(x.proposals().at(-1)?.id ?? '');
  assert.deepEqual(
    (await x.library.listFor('ada', 'work')).map((s) => [s.name, s.trusted, s.line]),
    [
      ['packing', true, 'Does packing.'],
      ['told-by-a-page', false, 'Told by a page'],
      ['ours', true, 'Written on the disk.'],
    ],
  );
});

test('settings: what is signed counts for these bytes and these bots, and off counts at once', async (t) => {
  const files = { 'SKILL.md': skillText('fax', 'CANARY words of the author.') };
  const x = await skillsStart(t);
  await x.made('ada');
  x.external('faxes', files);
  const key = 'skill:faxes:fax';
  const on = { enabled: true, digest: digestOfFiles(files), scripts: {}, bots: [] as string[] };
  assert.deepEqual(await named(x), []);
  assert.match((await why(x, 'faxes:fax')) ?? '', /has not switched it on/);
  x.item('thing_setting', key, on, x.device('stranger', { state: 'retired' }));
  await x.set(key, { ...on, digest: 'a'.repeat(64) });
  assert.deepEqual(await named(x), [], 'signed for other bytes');
  await x.set(key, { ...on, bots: ['ada'] });
  assert.deepEqual([await named(x), await named(x, 'ada')], [[], ['faxes:fax']]);
  assert.deepEqual(
    await x.library.states('primary', 'work'),
    [],
    'on for another bot: not there for this one',
  );
  await assert.rejects(x.library.resolve('primary', 'work', 'fax'), /there is no skill/);
  await x.set(key, { ...on, enabled: false });
  assert.deepEqual(await named(x, 'ada'), []);

  // Two bots with a skill of one name: a setting is for one of them.
  await x.save('bots/ada/skills', 'same');
  await x.save('bots/primary/skills', 'same');
  await x.set('skill:bot/ada:same', { ...on, enabled: false });
  assert.deepEqual([await named(x), await named(x, 'ada')], [['bot:same'], []]);

  for (const [k, v, code] of [
    ['skill:nobody', on, 'invalid_argument'],
    [key, { ...on, more: 1 }, 'invalid_argument'],
    [key, { ...on, digest: 'x' }, 'invalid_argument'],
    [key, { ...on, scripts: { 'a.sh': 'a'.repeat(64) } }, 'unsupported'],
    ...['x'.repeat(101), 'see https://a.example', 'two\nlines', '[a](b)', ' ', 'a\u202eb'].map(
      (localSummary) => [key, { ...on, localSummary }, 'invalid_argument'] as const,
    ),
  ] as const)
    await assert.rejects(x.stage(k, v), codeIs(code), JSON.stringify(v));
});

test('limits: a bot has 40 skills of its own that are on, and not one more', async (t) => {
  const x = await skillsStart(t);
  const files = Array.from({ length: 40 }, (_, i) => ({
    ...{ path: `bots/primary/skills/s${i}/SKILL.md`, text: skillText(`s${i}`) },
  }));
  const by = { kind: 'owner', deviceId: x.phone.deviceId } as const;
  const home = x.port('homeRepo');
  await home.commit({ verb: 'edit', actor: by, origin: 'owner', files });
  await assert.rejects(x.save('bots/primary/skills', 'one-more'), codeIs('invalid_argument'));
  const off = 'metadata:\n  xinu-enabled: "false"\n';
  await x.save('bots/primary/skills', 'one-more', { 'SKILL.md': skillText('one-more', 'x', '', off) });
  await x.save('bots/primary/skills', 's1', { 'SKILL.md': skillText('s1', 'Better.') });
  assert.equal((await named(x)).length, 40);

  // The other way to have one more: switching it on.
  const digest = digestOfFiles({ 'SKILL.md': skillText('one-more', 'x', '', off) });
  const on = { enabled: true, digest, scripts: {}, bots: [] as string[] };
  const one = 'skill:bot/primary:one-more';
  await assert.rejects(x.stage(one, on), /primary has 40 skills .* Switch one off first, such as s0, which/);
  assert.equal((await named(x)).length, 40);
  const s1 = digestOfFiles({ 'SKILL.md': skillText('s1', 'Better.') });
  await x.set('skill:bot/primary:s1', { ...on, enabled: false, digest: s1 });
  await x.set(one, on);
  assert.ok((await named(x)).includes('bot:one-more'));
  await assert.rejects(x.stage('skill:bot/primary:s1', null), codeIs('invalid_argument'));
});

test('precedence: an import never takes the name of one that ships, also when that one is off', async (t) => {
  const x = await skillsStart(t, {
    shipped: { clean: { 'SKILL.md': skillText('clean', 'Ours.', 'Ours.') } },
  });
  const files = { 'SKILL.md': skillText('clean', 'Theirs.', 'Theirs.') };
  x.external('other', files);
  await x.set('skill:other:clean', { enabled: true, digest: digestOfFiles(files) });
  const digest = (await x.library.resolve('primary', 'work', 'clean')).digest;
  assert.deepEqual(await named(x), ['builtin:clean']);
  await x.set('skill:builtin:clean', { enabled: false, digest });
  assert.deepEqual(await named(x), []);
  await assert.rejects(x.library.resolve('primary', 'work', 'clean'), /builtin:clean is off/);
  assert.equal((await x.library.resolve('primary', 'work', 'other:clean')).origin, 'external');
});
