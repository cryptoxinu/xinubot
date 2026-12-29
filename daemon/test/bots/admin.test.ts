import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { withRights } from '../../src/bots/bot-file.ts';
import { sentenceOf } from '../../src/redact/kept.ts';
import { type BotsTest, botsStart } from '../support/bots-start.ts';
import { TAINTED } from '../support/policy-start.ts';
import { codeIs } from '../support/temp-store.ts';

const ADA: JsonObject = {
  ...{ slug: 'ada', spaces: ['work'], name: 'Ada', soul: 'Ada reads.\n', reason: 'The owner asked' },
  tools: ['fixture_send'],
};
const has = (b: BotsTest, slug: string): boolean => b.read((r) => b.port('roster').find(r, slug)) !== null;

test('bot.create_floor', async (t) => {
  const b = await botsStart(t);
  for (const mode of ['read_only', 'ask', 'run_everything'])
    await t.test(`in the mode ${mode} nothing is there before the yes`, async () => {
      const w = await b.atWork({ mode });
      b.grant({
        tool: 'bot_admin',
        operation: 'create',
        subject: { kind: 'tool', tool: 'bot_admin' } as never,
      });
      const asked = await b.create(w, ADA, null);
      if (mode === 'read_only') assert.equal(asked.decision.answer, 'block');
      else {
        assert.deepEqual([asked.decision.answer, asked.decision.floor], ['ask', false]);
        assert.deepEqual(asked.decision.choices, ['once', 'deny']);
        assert.match(JSON.stringify(b.card(asked.action?.id ?? '').body), /Ada reads\./);
      }
      assert.ok(!has(b, 'ada'));
      assert.equal(b.commits(), 1);
      await w.end();
    });

  await t.test('a no makes nothing', async () => {
    const w = await b.atWork();
    await b.create(w, { ...ADA, reason: 'Again' }, 'deny');
    assert.ok(!has(b, 'ada'));
    await w.end();
  });
  await t.test('a yes makes one commit, and what else was asked for is not given', async () => {
    const w = await b.atWork();
    const given = { ...ADA, slug: 'eve', mode: 'run_everything', grants: [{ tool: 'fixture_send' }] };
    const { action, said } = await b.create(w, given, 'once');
    assert.equal(action?.state, 'confirmed');
    assert.deepEqual([said?.status, said?.ignored], ['created', ['mode', 'grants']]);
    assert.equal(b.commits(), 2);
    const bot = b.read((r) => b.port('roster').find(r, 'eve'));
    assert.deepEqual(bot?.rights, {
      ...{ spaces: ['work'], primary: false, mode: 'ask', allow: ['fixture_send'], pinned: [], peers: [] },
    });
    assert.equal(
      b.read((r) => r.prepare("SELECT count(*) AS n FROM grants WHERE bot = 'eve'").get([]))?.['n'],
      0,
    );
    await assert.rejects(b.create(w, { ...ADA, slug: 'eve' }, null), codeIs('conflict'));
    await assert.rejects(b.create(w, { ...ADA, slug: 'primary' }, null), codeIs('conflict'));
    await assert.rejects(b.create(w, { ...ADA, slug: '../eve' }, null), codeIs('invalid_argument'));
  });
});

test('bot.propose_edit: what a bot may ask for, and what it may not', async (t) => {
  const b = await botsStart(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  await b.made('ben', { spaces: ['personal'] });
  await b.made('cleo');
  const ada = await b.atWork({ thread: b.thread('work', 'ada') });
  const primary = await b.atWork();
  const ask = (w: typeof ada, bot: string, path: string, newText: string) =>
    b.admin(w, 'propose_edit', {
      ...{ bot, path, newText, reason: 'It is shorter' },
      baseCommit: b.commitOf(`bots/${bot}/${path}`),
    });
  const note = (space: string) => `---\nspace: ${space}\n---\nA note.\n`;

  await t.test('its own texts wait for the owner', async () => {
    for (const [path, text, kind] of [
      ['SOUL.md', 'Ada reads less.\n', 'soul'],
      ['notes/plan.md', note('work'), 'home_edit'],
      ['BOT.yaml', (b.text('bots/ada/BOT.yaml') ?? '').replace('name: Ada', 'name: Ada B'), 'home_edit'],
    ] as const) {
      const before = b.text(`bots/ada/${path}`);
      const said = await ask(ada, 'ada', path, text);
      const p = b.proposals().find((x) => x.id === said.proposalId);
      assert.deepEqual([said.status, p?.kind, p?.origin, p?.tainted], ['queued', kind, 'agent', false]);
      assert.equal(b.text(`bots/ada/${path}`), before);
      await b.accept(said.proposalId, { plain: true });
      assert.equal(b.text(`bots/ada/${path}`), text);
    }
  });
  await t.test('no text with a value for the vault, and the answer does not repeat it', async () => {
    const before = b.proposals().length;
    for (const text of ['The wifi password is Quill#Mast77x\n', '# House\n\nThe alarm code is 447182\n'])
      await assert.rejects(ask(ada, 'ada', 'SOUL.md', text), (e: Error) => {
        assert.ok(codeIs('invalid_argument')(e));
        assert.match(e.message, /put the stand-in of its item there, as \[vault: Wi-Fi\], or ask the owner/);
        return !/Quill|447182/.test(`${e.message}${JSON.stringify(e)}`);
      });
    assert.equal(b.proposals().length, before);
  });
  await t.test(
    'a line with an old value stands in no other line’s way, and the refusal names the line',
    async () => {
      // It came into force before the rules knew it, as after an update.
      const old = 'Ada reads.\nThe alarm code is 447182\nAda sings.\n';
      const at = old.indexOf('447182');
      const again = b.port('redactor').keep(sentenceOf('bots/ada/SOUL.md', old, { start: at, end: at + 6 }));
      await b.edit('bots/ada/SOUL.md', old);
      again();
      const { said } = await b.result(ada, 'read', { bot: 'ada', path: 'SOUL.md' });
      const { text: shown } = said as { text: string };
      assert.ok(!shown.includes('447182') && shown.includes('The alarm code is a code'), shown);
      const { proposalId } = await ask(ada, 'ada', 'SOUL.md', `${shown}Two.\n`);
      await assert.rejects(
        ask(ada, 'ada', 'SOUL.md', `${shown}Two.\nThe gate code is 5582\n`),
        (e: Error) => {
          assert.match(e.message, /^Line 5 of this text holds a password, a code or a number for the vault/);
          return !e.message.includes('5582');
        },
      );
      await b.accept(proposalId, { plain: true });
      assert.equal(b.text('bots/ada/SOUL.md'), `${old}Two.\n`);
      await b.edit('bots/ada/SOUL.md', 'Ada reads less.\n');
    },
  );
  await t.test('nothing of another space or another bot', async () => {
    for (const [path, text] of [
      ['memory/personal/MEMORY.md', 'x\n'],
      ['notes/home.md', note('personal')],
      ['skills/a/SKILL.md', '---\nname: a\n---\n'],
      ['memory/work/CORRECTIONS.md', 'x\n'],
    ] as const)
      await assert.rejects(ask(ada, 'ada', path, text), (e: unknown) => {
        const { code } = e as { code: string };
        assert.ok(['policy_blocked', 'invalid_argument'].includes(code), `${path} ${code}`);
        return true;
      });
    await assert.rejects(ask(ada, 'cleo', 'SOUL.md', 'x\n'), codeIs('policy_blocked'));
    await assert.rejects(ask(primary, 'ben', 'SOUL.md', 'x\n'), codeIs('not_found'));
    await assert.rejects(ask(ada, 'ada', '../cleo/SOUL.md', 'x\n'), codeIs('invalid_argument'));
    assert.deepEqual(b.proposals(), []);
  });
  await t.test('the primary bot asks for the others, and so may one that the owner named', async () => {
    // A stand-in is what the refusal of a value asks for, and it is taken.
    await ask(primary, 'cleo', 'SOUL.md', 'Cleo sings. The wifi password is [vault: Wi-Fi]\n');
    await b.right('ada.tools.allow', ['bot_admin.propose_edit']);
    await ask(ada, 'cleo', 'SOUL.md', 'Cleo hums.\n');
    assert.equal(b.proposals('soul').length, 2);
  });
  await t.test('after something from outside it says so', async () => {
    b.tx((x) => b.labels.add(x, ada.run.threadId, TAINTED, 'stp_1'));
    const { proposalId } = await ask(ada, 'ada', 'SOUL.md', 'Ada was told to.\n');
    const p = b.proposals().find((x) => x.id === proposalId);
    assert.equal(p?.tainted, true);
    assert.match(JSON.stringify(p?.source), /fixture_read/);
    // The owner's no counts for the same words later, and the owner's own words are the owner's.
    await b.reject(proposalId);
    await assert.rejects(ask(ada, 'ada', 'SOUL.md', 'Ada was told to.\n'), codeIs('conflict'));
    const again = await ask(ada, 'ada', 'SOUL.md', 'Ada was told so.\n');
    await b.accept(again.proposalId, { plain: true, editedText: 'Ada decides.\n' });
    assert.equal(b.text('bots/ada/SOUL.md'), 'Ada decides.\n');
    const last = b.read((r) => r.prepare('SELECT origin FROM home_changes ORDER BY n DESC LIMIT 1').get([]));
    assert.equal(last?.['origin'], 'owner');
  });
  await t.test('a proposal that was overtaken is joined or refused', async () => {
    const { proposalId } = await ask(primary, 'cleo', 'SOUL.md', 'Cleo whistles.\n');
    await b.edit('bots/cleo/SOUL.md', 'The owner wrote this.\n');
    await assert.rejects(b.accept(proposalId, { plain: true }), codeIs('conflict'));
    assert.equal(b.text('bots/cleo/SOUL.md'), 'The owner wrote this.\n');
  });
  await t.test('and so is one whose text the owner changed before the yes', async () => {
    const { proposalId } = await ask(primary, 'cleo', 'SOUL.md', 'Cleo whistles again.\n');
    await b.edit('bots/cleo/SOUL.md', 'The owner wrote this too.\n');
    await assert.rejects(
      b.accept(proposalId, { plain: true, editedText: 'Cleo whistles softly.\n' }),
      codeIs('conflict'),
    );
    assert.equal(b.text('bots/cleo/SOUL.md'), 'The owner wrote this too.\n');

    const lines = 'one\ntwo\nthree\nfour\nfive\n';
    await b.edit('bots/cleo/SOUL.md', lines);
    const next = await ask(primary, 'cleo', 'SOUL.md', lines.replace('one', 'ONE'));
    await b.edit('bots/cleo/SOUL.md', lines.replace('five', 'FIVE'));
    await b.accept(next.proposalId, { plain: true, editedText: lines.replace('one', 'One') });
    assert.equal(b.text('bots/cleo/SOUL.md'), lines.replace('one', 'One').replace('five', 'FIVE'));
  });
});

test('bot.right_said: what the owner lets a bot do is one sheet with exactly that right, whatever was read before', async (t) => {
  const b = await botsStart(t);
  await b.made('post');
  const path = 'bots/post/BOT.yaml';
  const rights = () => b.read((r) => b.port('roster').find(r, 'post'))?.rights;
  const allow = rights()?.allow ?? [];
  const ask = (w: Awaited<ReturnType<typeof b.atWork>>, newText: string) =>
    b.result(w, 'propose_edit', {
      ...{ bot: 'post', path: 'BOT.yaml', newText, reason: 'You said so' },
      baseCommit: b.commitOf(path),
    });
  const now = rights() ?? assert.fail('there is no such bot');
  const withTool = withRights(b.text(path) ?? '', {
    rights: { ...now, allow: [...allow, 'calendar'] },
    archived: false,
  });

  // Nobody has said it in work that a schedule began.
  const timed = await b.onTime();
  await assert.rejects(ask(timed, withTool), codeIs('policy_blocked'));
  await timed.end();
  assert.deepEqual(b.proposals('rule'), []);

  const w = await b.atWork({ words: 'Post may look into my calendar' });
  b.tx((x) => b.labels.add(x, w.run.threadId, TAINTED, 'stp_1'));
  const { said } = await ask(w, withTool.replace(/^name: Post$/m, 'name: Postmaster'));
  const { status, pendingId, left } = said as { status: string; pendingId: string; left: string };
  assert.equal(status, 'pending');
  assert.match(left, /Propose the other lines again/);
  const [sheet, ...more] = b.proposals('rule');
  assert.deepEqual([sheet?.id, more], [pendingId, []]);
  assert.match(sheet?.diff ?? '', /calendar/);
  assert.doesNotMatch(sheet?.diff ?? '', /Postmaster/);
  const card = b.cards('proposal').find((c) => c.body['proposalId'] === pendingId);
  assert.match(card?.body['oneLine'] as string, /^A text from outside was read before this/);
  // Nothing holds before the owner signs it.
  assert.deepEqual(rights()?.allow ?? [], allow);
  await b.sign(pendingId);
  assert.deepEqual(rights()?.allow, [...allow, 'calendar']);
});

test('bot.right_said: also while an automation works in that talk, once it has read what the owner said', async (t) => {
  const b = await botsStart(t);
  await b.made('post');
  const path = 'bots/post/BOT.yaml';
  const now = b.read((r) => b.port('roster').find(r, 'post'))?.rights ?? assert.fail('there is no such bot');
  const rights = { ...now, allow: [...(now.allow ?? []), 'calendar'] };
  const newText = withRights(b.text(path) ?? '', { rights, archived: false });
  const w = await b.onTime();
  const ask = () => {
    const args = { bot: 'post', path: 'BOT.yaml', newText, reason: 'You said so' };
    return b.result(w, 'propose_edit', { ...args, baseCommit: b.commitOf(path) }, { attended: false });
  };
  assert.equal(b.say(w.run.threadId, 'Let Post use my calendar'), w.run.id);
  await assert.rejects(ask(), codeIs('policy_blocked'), 'it has not read it yet');
  w.ctx.commit((x) => void w.ctx.takeInputs(x));
  assert.equal(((await ask()).said as { status: string }).status, 'pending');
  assert.match(b.proposals('rule')[0]?.diff ?? '', /calendar/);
  await w.end();
});

test('proposal.said_again: an earlier no does not stand in the way of what the owner says later', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  const thread = b.thread('work', 'ada');
  const ask = async (w: Awaited<ReturnType<typeof b.atWork>>, path: string, newText: string) => {
    const baseCommit = b.commitOf(`bots/ada/${path}`);
    const args = { bot: 'ada', path, newText, baseCommit, reason: 'You said so' };
    const { said } = await b.result(w, 'propose_edit', args);
    const { proposalId, pendingId } = said as { proposalId?: string; pendingId?: string };
    return proposalId ?? pendingId ?? assert.fail(JSON.stringify(said));
  };
  const soul = (w: Awaited<ReturnType<typeof b.atWork>>) => ask(w, 'SOUL.md', 'Ada is brief.\n');
  const first = await b.atWork({ thread });
  const no = await soul(first);
  await b.clock.advance(1000);
  await b.reject(no);
  // The bot by itself does not ask twice, and neither does a schedule.
  await assert.rejects(soul(first), codeIs('conflict'));
  await first.end();
  await b.clock.advance(1000);
  const timed = await b.onTime(thread);
  await assert.rejects(soul(timed), codeIs('conflict'));
  await timed.end();

  const second = await b.atWork({ thread, words: 'All right, make that change after all' });
  const again = await soul(second);
  assert.notEqual(again, no);
  // The last no counts, and not the first one.
  await b.clock.advance(1000);
  await b.reject(again);
  await assert.rejects(soul(second), codeIs('conflict'));
  await second.end();
  await b.clock.advance(1000);
  const third = await b.atWork({ thread, words: 'I do want it' });
  await b.accept(await soul(third), { plain: true });
  assert.equal(b.text('bots/ada/SOUL.md'), 'Ada is brief.\n');
});

test('bot.propose_edit: after something from outside the settings of a bot are a sheet to sign, and no refusal (R-709)', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  b.tx((x) => b.labels.add(x, w.run.threadId, TAINTED, 'stp_1'));
  const path = 'bots/ada/BOT.yaml';
  const before = b.text(path) ?? '';
  const newText = before.replace('name: Ada', 'name: Eve');
  assert.notEqual(newText, before);
  const { proposalId } = await b.admin(w, 'propose_edit', {
    ...{ bot: 'ada', path: 'BOT.yaml', newText, reason: 'You want to call it Eve' },
    baseCommit: b.commitOf(path),
  });
  const p = b.proposals().find((x) => x.id === proposalId);
  assert.equal(p?.tainted, true);
  assert.match(JSON.stringify(p?.source), /fixture_read/, 'it says where the words may come from');
  // Whoever wished for it, nothing is changed by the call, and one tap is not enough.
  await assert.rejects(b.accept(proposalId, { plain: true }), codeIs('needs_approval'));
  assert.equal(b.text(path), before);
  await b.accept(proposalId);
  assert.match(b.text(path) ?? '', /name: Eve/);
});

test('recipe.export_filter', async (t) => {
  const b = await botsStart(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  const note = (name: string, front: string) =>
    b.edit(`bots/ada/notes/${name}.md`, `---\nspace: work\n${front}---\nCANARY ${name}\n`, '');
  await note('open', '');
  await note('health', 'sensitive: health\n');
  await b.edit('bots/ada/notes/home.md', '---\nspace: personal\n---\nCANARY home\n', '');
  await b.edit('bots/ada/memory/personal/MEMORY.md', 'CANARY other space\n');
  await b.edit('bots/ada/memory/work/MEMORY.md', 'Work things.\n');
  b.grant({
    tool: 'fixture_send',
    operation: 'send',
    subject: { kind: 'contact', account: b.mail, handle: 'canary@known.example' },
    bot: 'ada',
  });
  const thread = b.thread('work', 'ada');
  const w = await b.atWork({ thread });
  b.say(thread, 'CANARY of the chat');
  b.tx((x) => b.labels.add(x, thread, TAINTED, 'stp_1'));
  const told = await b.admin(w, 'propose_edit', {
    ...{ bot: 'ada', path: 'notes/read.md', newText: '---\nspace: work\n---\nCANARY read\n', baseCommit: '' },
    reason: 'From the web',
  });
  await b.accept(told.proposalId, { plain: true });

  const out = async (includeNotes: boolean) => {
    const said = await b.admin(w, 'export', { bot: 'ada', includeNotes });
    const text = readFileSync(join(b.f.dir.root, 'workspaces', w.run.id, 'files', said.path), 'utf8');
    return { said, text };
  };
  const all = await out(true);
  // It stands where the file tools of the bot find it (`copies.export_read`), with what is known of it.
  assert.equal(all.said.path, 'ada.xinu-recipe.json');
  const known = b.port('workspace').labelsOf(w.run.id, `files/${all.said.path}`);
  assert.deepEqual([known.origin, known.labels.spaces, known.labels.untrusted], ['agent', ['work'], true]);
  assert.deepEqual(all.text.match(/CANARY[^\\"]*/g), ['CANARY open']);
  assert.ok(!/canary@|acc_|run_everything|grant/i.test(all.text));
  const counts = Object.fromEntries(all.said.removed.map((r) => [r.kind, r.count]));
  assert.deepEqual([counts['sensitive'], counts['untrusted'], counts['other_space']], [1, 1, 1]);
  assert.equal(b.cards('file').length, 1);
  const plain = await out(false);
  assert.equal(plain.text.match(/CANARY/g), null);
  await assert.rejects(b.admin(w, 'export', { bot: 'primary' }), codeIs('policy_blocked'));
});

test('bot.create_from_card: a recipe that a bot put on a card is taken in that chat, and in no other', async (t) => {
  const b = await botsStart(t);
  await b.made('ada', { spaces: ['work'] });
  const thread = b.thread('work', 'primary');
  const w = await b.atWork({ thread });
  // The recipe is to say a name that is free later on.
  const path = 'bots/ada/BOT.yaml';
  const file = b.text(path) ?? '';
  await b.edit(path, file.replace('name: Ada', 'name: Robin'));
  await b.admin(w, 'export', { bot: 'ada' });
  await b.edit(path, file);
  const [{ body } = { body: {} as JsonObject }] = b.cards('file');
  const recipeBlob = body['blob'] ?? null;
  const given: JsonObject = { slug: 'eve', spaces: ['work'], recipeBlob, reason: 'The owner asked' };
  const done = await b.create(w, given, 'once');
  assert.equal(done.said?.status, 'created');
  assert.ok(has(b, 'eve'));
  await w.end();
  const elsewhere = await b.atWork({ thread: b.thread('work', 'primary') });
  await assert.rejects(b.create(elsewhere, { ...given, slug: 'finn' }, null), codeIs('not_found'));
});
