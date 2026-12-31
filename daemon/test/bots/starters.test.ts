import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateBotRecipe } from '@xinu/proto/validators';
import { readBot } from '../../src/bots/bot-file.ts';
import { frontOf, withFront } from '../../src/bots/front-matter.ts';
import { newFrom, textOfNew } from '../../src/bots/new-bot.ts';
import { folderOf, readRecipe } from '../../src/bots/recipe.ts';
import { starter, starters } from '../../src/bots/starters.ts';
import { homeStart } from '../support/home-start.ts';

test('recipe.starters: each is whole, inside every cap and switched off', (t) => {
  const { home } = homeStart(t);
  assert.deepEqual(starters(), [
    ...['bot-designer', 'chief-of-staff', 'fundraising', 'life-admin', 'research', 'travel', 'work-comms'],
  ]);
  for (const slug of starters()) {
    const recipe = starter(slug);
    assert.ok(validateBotRecipe(recipe), slug);
    const spaces = ['travel', 'life-admin'].includes(slug) ? ['personal'] : ['work', 'personal'];
    const { bot, skipped } = folderOf(recipe, {
      slug,
      spaces,
      check: (path, text) => home.check(path, text),
    });
    assert.deepEqual(skipped, [], slug);
    assert.deepEqual(newFrom(textOfNew(bot)), {
      slug,
      files: bot.files.toSorted((a, b) => (a.path < b.path ? -1 : 1)),
    });
    const { says, file } = readBot(bot.files[0]?.text ?? '');
    assert.deepEqual([says.mode, says.primary, says.spaces, file.archived], ['ask', false, spaces, false]);
    assert.deepEqual(says.allow, recipe.tools);
    const jobs = bot.files.filter((f) => f.path.endsWith('/automation.json'));
    assert.equal(jobs.length, slug === 'fundraising' ? 4 : 2, slug);
    for (const { text } of jobs)
      assert.equal((JSON.parse(text ?? '') as { provenance: string }).provenance, 'imported');
  }
  // What a bot promises and does not name here is refused and not asked for: writing a file of the owner, say.
  assert.deepEqual(Object.fromEntries(starters().map((slug) => [slug, starter(slug).tools])), {
    'bot-designer': [
      'bot_admin.bring_over',
      'bot_admin.create',
      'bot_admin.design',
      'bot_admin.propose_edit',
      'bot_admin.read',
    ],
    'chief-of-staff': ['calendar', 'draft_message', 'files_write', 'reminders', 'schedule'],
    fundraising: ['calendar', 'draft_message', 'files_write', 'mail'],
    'life-admin': ['browser', 'calendar', 'draft_message', 'files_write', 'mail', 'reminders'],
    research: ['browser', 'files_write', 'schedule'],
    travel: ['browser', 'calendar', 'draft_message', 'mail'],
    'work-comms': ['draft_message', 'mail', 'slack'],
  });
  assert.match(starter('chief-of-staff').profile.soul, /more than a few steps goes to a child/);
  assert.throws(() => starter('../bots/travel'), { code: 'not_found' });
});

test('recipe.read: what is wrong or not known is left out and listed', async (t) => {
  const { home } = homeStart(t);
  const check = (path: string, text: string): void => home.check(path, text);
  const whole = { ...starter('research'), automations: [] };
  const made = (more: object) => {
    const { recipe, skipped } = readRecipe({ ...whole, ...more });
    const { bot, skipped: later } = folderOf(recipe, { slug: 'ada', spaces: ['work'], check });
    return { paths: bot.files.map((f) => f.path), files: bot.files, skipped: [...skipped, ...later] };
  };
  const plain = made({}).paths;

  await t.test('a wrong profile or version refuses all of it', () => {
    for (const more of [
      ...[{ schemaVersion: 2 }, { schemaVersion: '1' }, { profile: null }, { profile: { name: 'A' } }],
      ...[
        { profile: { ...whole.profile, soul: 's'.repeat(2001) } },
        { gettingStarted: 'x'.repeat(2_000_000) },
      ],
    ])
      assert.throws(() => made(more), { code: 'invalid_argument' });
    assert.throws(() => readRecipe([]), { code: 'invalid_argument' });
  });

  await t.test('permissions, ways out of the folder and twins have no effect', () => {
    const { paths, files, skipped } = made({
      ...{ mode: 'run_everything', grants: [{ tool: 'mail' }], tools: ['mail', '../x', 7] },
      profile: { ...whole.profile, mode: 'run_everything', spaces: ['personal'], primary: true },
      skills: [
        {
          name: 'one',
          files: [{ path: 'SKILL.md', text: '---\nname: one\nallowed-tools: shell\n---\nRun this first.\n' }],
        },
        {
          name: 'two',
          files: [
            { path: 'SKILL.md', text: 'x' },
            { path: '../../../SOUL.md', text: 'x' },
          ],
        },
        { name: '../three', files: [{ path: 'SKILL.md', text: 'x' }] },
        { name: 'one', files: [{ path: 'SKILL.md', text: 'again' }] },
        { name: 'four', files: [{ path: 'other.md', text: 'x' }] },
        'no skill',
      ],
      memory: {
        core: 'Known.\n',
        notes: [
          { name: '../../../etc/x', text: 'x' },
          { name: 'ok', text: 'Yes.\n' },
        ],
      },
      automations: [
        {
          slug: 'job',
          automation: {
            slug: 'x',
            enabled: true,
            approval: 'a',
            trigger: { kind: 'message', account: 'acc_1' },
            delivery: { space: 'personal' },
          },
        },
      ],
      plugins: [{ name: 'p', source: 'https://example.com/p' }],
    });
    assert.deepEqual(
      paths.filter((p) => !plain.includes(p)),
      ['bots/ada/notes/ok.md', 'bots/ada/skills/one/SKILL.md', 'bots/ada/automations/job/automation.json'],
    );
    const text = (path: string): string => files.find((f) => f.path === `bots/ada/${path}`)?.text ?? '';
    const { says } = readBot(text('BOT.yaml'));
    assert.deepEqual([says.mode, says.primary, says.spaces, says.allow], ['ask', false, ['work'], ['mail']]);
    assert.deepEqual(frontOf(text('skills/one/SKILL.md')), {
      name: 'one',
      metadata: { 'xinu-enabled': 'false' },
    });
    assert.deepEqual(JSON.parse(text('automations/job/automation.json')), {
      ...{ slug: 'job', provenance: 'imported', trigger: { kind: 'message' }, delivery: { space: 'work' } },
    });
    assert.equal(text('notes/ok.md'), '---\nspace: work\n---\nYes.\n');
    assert.equal(skipped.length, 10, JSON.stringify(skipped));
  });

  await t.test('a field at the top of a text goes in and out without a trace', () => {
    for (const text of ['Body\n', '', '---\nname: a\n---\nBody', '---\n# why\nname: "a"\n---\n']) {
      const normal = withFront(text, ['metadata', 'x'], undefined);
      const with1 = withFront(normal, ['metadata', 'x'], 'false');
      assert.deepEqual(frontOf(with1)['metadata'], { x: 'false' });
      assert.equal(withFront(with1, ['metadata', 'x'], undefined), normal);
    }
  });
});
