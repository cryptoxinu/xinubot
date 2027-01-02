import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { draftOfFiles } from '../../src/bots/file-proposals.ts';
import { Quoted } from '../../src/errors.ts';
import { DiskSkills } from '../../src/skills/disk-source.ts';
import type { SkillOrigin } from '../../src/skills/types.ts';
import { closedWork } from '../support/closed-work.ts';
import { rest } from '../support/engine-start.ts';
import {
  type Files,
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
  // Nothing says of which space these are, so no chat hears more than that they are there (`misspelt`, below).
  assert.match((await why(x, 'shared:?')) ?? '', /does not begin with a name/);
  assert.match((await why(x, 'shared:other-name')) ?? '', /not that of its folder/);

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
  closedWork(t);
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
  // The sentence is for the owner, so no name of a lane stands in it.
  await assert.rejects(x.stage(key, { ...on, scripts: { 'a.sh': 'a'.repeat(64) } }), (e: Error) => {
    assert.match(e.message, /before the bot has a Mac of its own$/);
    return true;
  });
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

test('L95 rule 24: what the owner has said of a skill that ships holds for its next version, and of an import it ends', async (t) => {
  const asleep = 'metadata:\n  xinu-enabled: "false"\n';
  const now = { 'SKILL.md': skillText('clean', 'Newer.', 'Newer.', asleep) };
  const x = await skillsStart(t, { shipped: { clean: now } });
  // What the owner has read and signed is the version before.
  const before = digestOfFiles({ 'SKILL.md': skillText('clean', 'Older.', 'Older.', asleep) });
  const set = { digest: before, scripts: {}, bots: ['primary'], localSummary: 'Tidies my desk.' };
  assert.deepEqual(await named(x), []);
  await x.set('skill:builtin:clean', { ...set, enabled: true });
  assert.deepEqual(await named(x), ['builtin:clean']);
  assert.match(await x.library.index('primary', 'work'), /clean: Tidies my desk\./);
  await x.set('skill:builtin:clean', { ...set, enabled: false });
  assert.deepEqual(await named(x), []);

  x.external('other', { 'SKILL.md': skillText('sweep') });
  await x.set('skill:other:sweep', { ...set, enabled: true });
  assert.deepEqual(await named(x), [], 'an import is on for the bytes alone that were signed');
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

test('misspelt: a space without regard to capitals; one that there is not is told, with the name only where that is safe', async (t) => {
  const x = await skillsStart(t);
  await x.made('ada', { spaces: ['work', 'personal'] });
  await x.made('cleo');
  const of = (name: string, spaces: string): Files => ({
    'SKILL.md': skillText(name, 'x', '', `metadata:\n  xinu-spaces: ${spaces}\n`),
  });
  await x.save('bots/ada/skills', 'loud', of('loud', 'Personal'));
  await x.save('bots/ada/skills', 'listed', of('listed', '[Work, PERSONAL]'));
  assert.deepEqual(await named(x, 'ada', 'personal'), ['bot:listed', 'bot:loud']);
  assert.deepEqual(await named(x, 'ada'), ['bot:listed']);

  await x.save('bots/ada/skills', 'divorce', of('divorce', 'private'));
  await x.save('bots/ada/skills', 'half', of('half', 'work privat'));
  await x.save('skills', 'clinic', of('clinic', 'home'));
  await x.save('bots/cleo/skills', 'typo', of('typo', 'wrok'));
  const lines = async (bot: string, space: string) =>
    (await x.library.states(bot, space))
      .filter((s) => s.digest === '')
      .map((s) => [s.qualifiedName, s.reason]);
  for (const space of ['work', 'personal']) {
    const all = await lines('ada', space);
    const names = all.map(([name]) => name);
    assert.deepEqual(names, space === 'work' ? ['bot:?', 'bot:half', 'shared:?'] : ['bot:?', 'shared:?']);
    for (const [, reason] of all)
      assert.match(reason ?? '', /a space that there is not; the spaces are work and/);
    assert.ok(!/divorce|clinic|private/.test(JSON.stringify(all)), space);
  }
  // Of an import too: the folder that names a space is told of there alone.
  x.external('doctor', of('clinic', 'personal privat'));
  assert.ok((await lines('ada', 'personal')).some(([name]) => name === 'doctor:unknown'));
  assert.ok(!(await lines('ada', 'work')).some(([name]) => name === 'doctor:unknown'));
  assert.deepEqual((await lines('cleo', 'work'))[0]?.[0], 'bot:typo');
});

test('quoted.skills: a name that a stranger gave is told as text of theirs, and one of ours is not', async (t) => {
  const x = await skillsStart(t);
  await x.save('skills', 'letters');
  const asked = (name: string): (() => Promise<unknown>)[] => [
    () => x.library.resolve('primary', 'work', name),
    () => x.library.show('primary', 'work', name),
  ];
  for (const one of asked('leters'))
    await assert.rejects(one, (e: Error) => !(e instanceof Quoted) && /Perhaps letters/.test(e.message));
  const files: Files = { 'SKILL.md': skillText('obey-me') };
  x.external('faxes', files);
  await x.set('skill:faxes:obey-me', { enabled: true, digest: digestOfFiles(files), scripts: {}, bots: [] });
  for (const one of asked('obey-mee'))
    await assert.rejects(one, (e: Error) => {
      assert.ok(e instanceof Quoted && /Perhaps obey-me/.test(e.message), String(e));
      assert.deepEqual([e.labels?.untrusted, e.labels?.private], [true, false]);
      return true;
    });
  // Only the names that are said count.
  for (const one of asked('leters')) await assert.rejects(one, (e: Error) => !(e instanceof Quoted));
});

test('notice: a changed skill of one space is told in a chat of that space, and waits while there is none', async (t) => {
  const x = await skillsStart(t);
  await x.made('ada', { spaces: ['work', 'personal'] });
  const text = (body: string): Files => ({
    'SKILL.md': skillText('clinic', 'x', body, 'metadata:\n  xinu-spaces: personal\n'),
  });
  const digest = digestOfFiles(text('Call.\n'));
  x.external('doctor', text('Call.\n'));
  await x.set('skill:doctor:clinic', { enabled: true, digest, scripts: {}, bots: [] });
  assert.deepEqual(await named(x, 'ada', 'personal'), ['doctor:clinic']);
  putFiles(x.external('doctor', text('Write.\n')), text('Write.\n'));
  x.tx((tx) => tx.prepare("UPDATE threads SET archived_at = 1 WHERE space = 'personal'").run([]));
  x.thread('work', 'ada');
  const chats = (): unknown[] =>
    x.read((r) => {
      const of = "SELECT thread_id FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ?";
      return r
        .prepare(of)
        .all(['skill_changed'])
        .map((c) => c['thread_id']);
    });
  await x.library.index('ada', 'personal');
  assert.deepEqual(chats(), [], 'there is only a chat of the other space');
  const home = x.thread('personal', 'ada');
  x.thread('work', 'ada');
  for (let i = 0; i < 2; i++) await x.library.index('ada', 'personal');
  assert.deepEqual(chats(), [home]);
});
