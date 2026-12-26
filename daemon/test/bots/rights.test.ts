import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutomationRef, Json } from '@xinu/proto';
import { reply, send } from '../fakes/fixture-tools.ts';
import { type BotsTest, botsStart } from '../support/bots-start.ts';
import { rest } from '../support/engine-start.ts';
import { codeIs } from '../support/temp-store.ts';

const FILE = 'bots/primary/BOT.yaml';
const rightsOf = (b: BotsTest, slug = 'primary') => {
  const found = b.read((r) => b.port('roster').find(r, slug));
  assert.ok(found !== null);
  return found.rights;
};

test('bot.permission_edit_pending', async (t) => {
  const b = await botsStart(t, (h) =>
    h.provide('presence', {
      active: () => [{ deviceId: 'dev', canApprove: true, since: 0 }],
      connected: () => true,
    }),
  );
  b.thread();
  await b.made('ada', { spaces: ['work', 'personal'] });
  const own = 'bots/ada/BOT.yaml';
  const before = rightsOf(b, 'ada');
  const text = b.text(own) ?? '';
  const edits: [string, string][] = [
    ['spaces', text.replace(/spaces:\n(?: +- \w+\n)+/, 'spaces:\n  - work\n')],
    ['mode', `${text}mode: run_everything\n`],
    ['tools.allow', text.replace('- fixture_send', '- fixture_send\n    - fixture_other')],
    ['tools.pinned', text.replace('tools:\n', 'tools:\n  pinned:\n    - bot_admin\n')],
    ['peers_readable', `${text}peers_readable:\n  - primary\n`],
    ['primary', `${text}primary: true\n`],
  ];

  for (const [field, wanted] of edits)
    await t.test(`${field}: by the route, on the disk and by a revert`, async () => {
      assert.notEqual(wanted, text, field);
      const byRoute = await b.edit(own, wanted);
      assert.deepEqual([typeof byRoute.pendingId, byRoute.commit], ['string', undefined]);
      assert.deepEqual(rightsOf(b, 'ada'), before);
      assert.equal(b.text(own), text);
      await b.route('POST /policy/pending/{id}/decline', {
        ...{ params: { id: byRoute.pendingId ?? '' }, body: { clientOpId: 'op' } },
      });

      b.write(own, wanted);
      await b.clock.advance(61_000);
      await rest();
      const [p] = b.proposals('home_edit');
      assert.ok(p !== undefined, 'the edit of the disk is asked for');
      await b.accept(p.id, { plain: true });
      assert.deepEqual(rightsOf(b, 'ada'), before, 'taking the file gives no right');
      const [staged] = b.proposals('rule');
      assert.ok(staged !== undefined);
      await b.sign(staged.id);
      const now = rightsOf(b, 'ada');
      assert.notDeepEqual(now, before);
      assert.match(b.text(own) ?? '', new RegExp(field === 'primary' ? 'primary: true' : '.'));
      await rest();
      assert.equal(b.onDisk(own), b.text(own));

      // Back again: a revert of the copy takes a signature like the change itself.
      const [last] = b.read((r) =>
        r
          .prepare(
            'SELECT change_id FROM home_changes c JOIN home_paths p ON p.n = c.n WHERE p.path = ? ORDER BY c.n DESC LIMIT 1',
          )
          .all([own]),
      );
      if (field === 'primary') {
        await b.right('primary.primary', true);
        return;
      }
      const back = await b.route<{ pendingId: string }>('POST /home/revert', {
        body: { commit: last?.['change_id'] as Json, clientOpId: 'op' },
      });
      assert.deepEqual(rightsOf(b, 'ada'), now);
      await b.sign(back.pendingId);
      assert.deepEqual(rightsOf(b, 'ada'), before);
    });

  await t.test('a plain field beside a right holds at once', async () => {
    const changed = (b.text(own) ?? '').replace('name: Ada', 'name: Ada L') + 'mode: read_only\n';
    const a = await b.edit(own, changed);
    assert.ok(a.commit !== undefined && a.pendingId !== undefined);
    assert.match(b.text(own) ?? '', /name: Ada L/);
    assert.equal(rightsOf(b, 'ada').mode, 'ask');
  });
  await t.test('and exactly one bot is the primary one', async () => {
    const primaries = () =>
      b.read((r) =>
        b
          .port('roster')
          .all(r)
          .filter((x) => x.rights.primary)
          .map((x) => x.slug),
      );
    assert.deepEqual(primaries(), ['primary']);
    await b.right('ada.primary', true);
    assert.deepEqual(primaries(), ['ada']);
    assert.ok(!(b.text(FILE) ?? '').includes('primary: true'));
    for (const value of [false, null])
      await assert.rejects(b.right('ada.primary', value), codeIs('invalid_argument'));
    assert.deepEqual(primaries(), ['ada']);
  });
  await t.test('what names nothing is refused', async () => {
    for (const [key, value] of [
      ...([
        ['ada.mode', 'all'],
        ['ada.spaces', []],
        ['ada.spaces', ['attic']],
        ['ada.tools.allow', 'x'],
      ] as const),
      ...([
        ['ada.tools.pinned', ['mcp:shop']],
        ['ada.peers_readable', ['ada']],
        ['ada.colour', 1],
      ] as const),
    ])
      await assert.rejects(b.right(key, value as Json), codeIs('invalid_argument'), key);
    await assert.rejects(b.right('nobody.mode', 'ask'), codeIs('not_found'));
  });
});

test('bot.new_rights', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  b.known(b.mail, 'sam@known.example');
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  const call = send(reply(b.mail));
  const asked = await b.judge(w.ctx, call);
  assert.equal(asked.answer, 'ask');
  for (const choice of ['once', 'task', 'always', 'deny'] as const)
    assert.ok(asked.choices?.includes(choice), JSON.stringify(asked));

  const { action } = await b.propose(w.ctx, call);
  b.decide(action?.id ?? '', 'always');
  assert.equal((await b.judge(w.ctx, call)).answer, 'allow', 'the grant works');

  // Any effect outside that no list names, whenever its tool came.
  for (const tool of ['fixture_other', 'fixture_card_send'])
    for (const mode of ['ask', 'run_everything']) {
      b.tx((t2) => t2.prepare('UPDATE runs SET mode = ? WHERE id = ?').run([mode, w.run.id]));
      const d = await b.judge(w.ctx, {
        ...call,
        ...(tool === 'fixture_other' ? { tool, operation: 'do', subject: null } : { tool }),
      });
      assert.equal(d.answer, 'block', `${tool} ${mode}`);
    }
});

test('bot.rights_change', async (t) => {
  const approved: AutomationRef[][] = [];
  let version = 1;
  const digests = {
    affected: (bot: string, next: { tools: string[]; mode: string }): AutomationRef[] =>
      ['morning', 'evening', 'weekly'].map((slug) => ({
        ...{ bot, slug, version },
        digest: `${slug}:${version}:${next.mode}:${next.tools.join('+')}`,
      })),
    approve: (_: unknown, refs: AutomationRef[]) => void approved.push(refs),
  };
  const b = await botsStart(t, (h) => h.provide('automationDigests', digests));
  await b.made('ada');
  const stage = () =>
    b.route<{ pendingId: string; automations: Json[] }>('POST /policy/pending', {
      body: {
        items: [{ kind: 'bot_permission', key: 'ada.tools.allow', value: ['fixture_send', 'fixture_other'] }],
      },
    });
  const { pendingId, automations } = await stage();
  assert.equal(automations.length, 3);
  assert.match(JSON.stringify(automations), /morning:1:ask:fixture_send\+fixture_other/);

  version = 2;
  await assert.rejects(b.sign(pendingId, { automations }), codeIs('conflict'));
  assert.deepEqual([approved, rightsOf(b, 'ada').allow], [[], ['fixture_send']]);

  await b.route('POST /policy/pending/{id}/decline', {
    params: { id: pendingId },
    body: { clientOpId: 'op' },
  });
  const second = await stage();
  await b.sign(second.pendingId, { automations: second.automations.slice(0, 2) });
  assert.deepEqual(
    approved.map((refs) => refs.map((a) => a.slug)),
    [['morning', 'evening']],
  );
  assert.deepEqual(rightsOf(b, 'ada').allow, ['fixture_send', 'fixture_other']);
});

test('bot.mode: a signed mode counts for the run at work', async (t) => {
  const b = await botsStart(t);
  const w = await b.atWork();
  await b.right('primary.mode', 'read_only');
  assert.equal(b.run(w.run.id).mode, 'read_only');
  assert.match(b.text(FILE) ?? '', /mode: read_only/);
});
