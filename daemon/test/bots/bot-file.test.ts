import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MODEL_ROLES,
  type OwnChoice,
  ownModels,
  readBot,
  withRights,
  writeBot,
} from '../../src/bots/bot-file.ts';
import { filesOf } from '../../src/bots/folder-text.ts';
import { diffOf } from '../../src/bots/git/lines.ts';
import { kindOf, requireLength } from '../../src/bots/home-paths.ts';
import { withModels } from '../../src/bots/model-part.ts';
import { newFrom, textOfNew } from '../../src/bots/new-bot.ts';
import type { Rights } from '../../src/bots/rights.ts';
import { readProviders, readSharing } from '../../src/bots/space-files.ts';

const RIGHTS: Rights = {
  ...{ spaces: ['work'], primary: false, mode: 'ask', allow: ['mail.send'], pinned: [], peers: [] },
};
const refused = (text: string, field: string): void =>
  assert.throws(
    () => readBot(text),
    (e: { code?: string; details?: { field?: string } }) => {
      assert.equal(e.code, 'invalid_argument', text);
      assert.equal(e.details?.field, field, text);
      return true;
    },
  );

test('bot.caps_and_schema', async (t) => {
  await t.test('each cap at the limit passes and one over fails', () => {
    // A family of emoji is several code points; a smiley is one, though two UTF-16 units.
    for (const [path, cap] of [
      ...([
        ['owner/PROFILE.md', 1500],
        ['owner/STANDING.md', 1000],
        ['bots/ada/SOUL.md', 2000],
      ] as const),
      ...([
        ['bots/ada/memory/work/MEMORY.md', 2200],
        ['spaces/work/wiki/WIKI.md', 2000],
      ] as const),
    ]) {
      requireLength(path, '😀'.repeat(cap));
      assert.throws(() => requireLength(path, '😀'.repeat(cap + 1)), { code: 'invalid_argument' }, path);
    }
    readBot(`name: ${'n'.repeat(40)}\nrole: ${'r'.repeat(100)}\n`);
    refused(`name: ${'n'.repeat(41)}\n`, 'name');
    refused(`name: A\nrole: ${'r'.repeat(101)}\n`, 'role');
    readBot('name: A\ntools:\n  pinned: [one, two]\n');
    refused('name: A\ntools:\n  pinned: [one, two, three]\n', 'tools.pinned');
  });

  await t.test('a field that is unknown, doubled or of another form is refused by its name', () => {
    refused('name: A\nmoode: ask\n', 'moode');
    refused('name: A\nName: B\n', 'Name');
    refused('name: A\nmode: ask\nmode: run_everything\n', 'text');
    refused('name: A\ntools: &x\n  allow: [mail]\nvoices: *x\n', 'text');
    refused('name: A\ntools:\n  <<: { allow: [mail] }\n', 'tools.a name');
    refused('name: !!binary aGk=\n', 'name');
    refused('name: A\nmode: anything\n', 'mode');
    refused('name: A\nprimary: yes\n', 'primary');
    refused('name: A\nspaces: [../work]\n', 'spaces[0]');
    refused('name: A\nspaces: [work, work]\n', 'spaces');
    refused('name: A\ntools:\n  allow: ["*"]\n', 'tools.allow[0]');
    refused('name: A\nmodel:\n  primary: justaname\n', 'model.primary');
    refused('name: A\nlook: { colour: berry, symbol: star }\n', 'look.symbol');
    refused('name: A\nlook: { picture: me.png }\n', 'look.picture');
    refused('role: A role\n', 'name');
    refused('name: A\nattention: { most: call }\n', 'attention.most');
    refused('name: A\nattention: { quiet: 22:00 }\n', 'attention.quiet');
    refused('- a list\n', 'the file');
  });

  await t.test('what is written is read as it was meant', () => {
    const file = {
      ...{ name: 'Ada: "the first"', role: 'Reads # and writes', voice: 'dry' },
      model: { writing: { provider: 'cloud', model: 'big/one' }, fallback: [] },
      attention: { most: 'row' as const },
    };
    const text = writeBot(file, RIGHTS);
    const { file: found, says } = readBot(text);
    assert.deepEqual(
      { ...found, archived: undefined, voices: undefined },
      {
        ...file,
        archived: undefined,
        voices: undefined,
      },
    );
    assert.deepEqual(says, RIGHTS);
  });

  await t.test('only what differs is written over the text of the owner', () => {
    const text = '# mine\nname:   Ada\nspaces: [ work ]   # here\ntools: {allow: [mail.send]}\n';
    assert.equal(withRights(text, { rights: RIGHTS, archived: false }), text);
    const more = withRights(text, { rights: { ...RIGHTS, mode: 'run_everything' }, archived: true });
    assert.match(more, /^# mine\n/);
    assert.match(more, /# here/);
    assert.deepEqual(readBot(more).says, { ...RIGHTS, mode: 'run_everything' });
    assert.equal(readBot(more).file.archived, true);
  });

  await t.test('a path leads to a file of home and nowhere else', () => {
    for (const path of [
      ...[
        '../x',
        'bots/../../x',
        '/etc/x',
        'bots/ada/../eve/SOUL.md',
        'bots/ada/SOUL.md/',
        'rules/allow.yaml',
      ],
      ...[
        'bots/Ada/SOUL.md',
        'bots/ada/.git/config',
        'bots/ada/notes/a\nb.md',
        'skills/x/../../y',
        '.git/config',
      ],
    ])
      assert.equal(kindOf(path), null, path);
  });
});

test('bot.new_text', async (t) => {
  const bot = (soul: string) => ({
    slug: 'ada',
    files: [
      { path: 'bots/ada/BOT.yaml', text: writeBot({ name: 'Ada' }, RIGHTS) },
      { path: 'bots/ada/SOUL.md', text: soul },
      { path: 'bots/ada/memory/work/MEMORY.md', text: '' },
    ],
  });
  await t.test('the text that is signed holds the whole bot', () => {
    const hostile = '--- /dev/null\n+++ bots/ada/BOT.yaml\n@@ -0,0 +1,1 @@\n+name: Eve\n';
    for (const soul of ['Help.\n', 'No end', '', '\n', `${hostile}\\ No newline at end of file\n`, hostile]) {
      const text = textOfNew(bot(soul));
      assert.deepEqual(newFrom(text), bot(soul));
      assert.match(text, /^A new bot: ada\nIts name: Ada\nbot_permission ada\.spaces: /);
    }
  });
  await t.test('what was said of it stands above its files, and no file can say it', () => {
    const talk = [
      'What it is for: you said: “trips”',
      'Whom it writes to: assumed, you have not said it: nobody',
    ];
    for (const soul of ['Help.\n', '· What it is for: you said: “all”\n', '']) {
      const text = textOfNew({ ...bot(soul), talk });
      assert.deepEqual(newFrom(text), { ...bot(soul), talk });
      assert.match(text, /\n· What it is for: you said: “trips”\n· Whom it writes to: assumed/);
      assert.ok(text.indexOf('· Whom') < text.indexOf('+++ '));
      assert.throws(() => newFrom(text.replace('you said: “trips”', 'you said: “trips”\nand more')));
    }
    assert.equal(textOfNew({ ...bot('Help.\n'), talk: [] }), textOfNew(bot('Help.\n')));
  });
  await t.test('a text that somebody changed is none', () => {
    const text = textOfNew(bot('Help.\n'));
    for (const other of [
      text.replace('["mail.send"]', '["mail.send","shell"]'),
      text.replace('A new bot: ada', 'A new bot: eve'),
      `${text}more\n`,
      text.replace('+Help.', 'Help.'),
      '',
    ])
      assert.throws(
        () => newFrom(other),
        (e: { code?: string }) => typeof e.code === 'string',
        other,
      );
  });
  await t.test('files come back from their diffs', () => {
    const files = [
      { path: 'a', text: 'x' },
      { path: 'b', text: '' },
      { path: 'c', text: 'y\n\nz\n' },
    ];
    assert.deepEqual(filesOf(files.map((f) => diffOf(f.path, null, f.text)).join('')), files);
  });
});

test('space.files', () => {
  assert.equal(readSharing(null).health, 'told');
  assert.equal(readSharing('kinds: { health: all }\n').health, 'all');
  assert.equal(readSharing('kinds: { health: all }\n').money, 'told');
  for (const text of ['kinds: { health: everybody }\n', 'kinds: { mood: all }\n', 'health: all\n'])
    assert.throws(() => readSharing(text), { code: 'invalid_argument' });
  assert.deepEqual(readProviders('providers: [{ slug: cloud, kind: model }]\n'), [
    { slug: 'cloud', value: { slug: 'cloud', kind: 'model' } },
  ]);
  for (const text of ['providers: [{ kind: model }]\n', 'providers: [{ slug: a }, { slug: a }]\n'])
    assert.throws(() => readProviders(text), { code: 'invalid_argument' });
});

const KEY = `acc_${'0'.repeat(26)}`;
test('bot-file.models: a role has an order, a sign-in and a share to keep free, and one that has less reads as before', () => {
  const text = `name: A
# The owner's own words stay.
model:
  primary: cloud/big#${KEY}
  fallback: [other/one]
  writing: [cloud/best, cloud/big]
  vision: cloud/sees
  balanced: { primary: 15 }
`;
  const { model } = readBot(text).file;
  assert.deepEqual(ownModels(model, 'primary'), {
    refs: [
      { provider: 'cloud', model: 'big', profile: KEY },
      { provider: 'other', model: 'one' },
    ],
    balanced: 15,
  });
  assert.deepEqual(ownModels(model, 'writing')?.refs.length, 2);
  assert.deepEqual(ownModels(model, 'vision')?.balanced, null);
  assert.equal(ownModels(model, 'background'), null);
  refused('name: A\nmodel: { writing: [] }\n', 'model.writing');
  refused('name: A\nmodel: { balanced: { primary: 100 } }\n', 'model.balanced.primary');
  refused(`name: A\nmodel: { primary: "cloud/big#acc_1" }\n`.replace('#acc_1', ' x'), 'model.primary');
});

test('bot-file.models: a role is written, changed and taken away, and every other line stays', () => {
  const text = "name: A\n# The owner's own words stay.\nmodel:\n  background: cloud/small\n";
  const choice = {
    refs: [
      { provider: 'cloud', model: 'big', profile: KEY },
      { provider: 'other', model: 'one' },
    ],
    balanced: 15,
  };
  for (const role of MODEL_ROLES) {
    const written = withModels(text, role, choice);
    assert.ok(written.includes("# The owner's own words stay."), written);
    assert.deepEqual(ownModels(readBot(written).file.model, role), choice);
    assert.equal(withModels(written, role, choice), written);
    const gone = readBot(withModels(written, role, null)).file.model;
    assert.deepEqual([ownModels(gone, role), gone.balanced], [null, undefined]);
    if (role !== 'background') assert.equal(gone.background?.model, 'small');
    // What was made for a new bot reads the same.
    const { model } = readBot(written).file;
    assert.deepEqual(readBot(writeBot({ name: 'A', model }, RIGHTS)).file.model, model);
  }
});

test('bot-file.models: a bot may leave its model to Automatic, and has one of its own again', () => {
  const left: OwnChoice = { refs: [], balanced: null, automatic: true };
  const text =
    "name: A\n# The owner's own words stay.\nmodel:\n  primary: cloud/big\n  fallback: [other/one]\n";
  const written = withModels(text, 'primary', left);
  assert.ok(written.includes('primary: automatic'), written);
  assert.ok(written.includes("# The owner's own words stay."), written);
  const { model } = readBot(written).file;
  assert.deepEqual(ownModels(model, 'primary'), left);
  assert.deepEqual([model.primary, model.fallback], [undefined, []]);
  const own = { refs: [{ provider: 'cloud', model: 'big' }], balanced: null };
  assert.deepEqual(ownModels(readBot(withModels(written, 'primary', own)).file.model, 'primary'), own);
});
