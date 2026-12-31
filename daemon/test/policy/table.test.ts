import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, Labels, Mode } from '@xinu/proto';
import { validateMode } from '@xinu/proto/validators';
import type { Decision, ProposedAction, Risk } from '../../src/policy/types.ts';
import { type Call, mail, mcp, open, post, read, reply, send } from '../fakes/fixture-tools.ts';
import { BOTH, PRIVATE, type PolicyTest, TAINTED } from '../support/policy-start.ts';
import { other, ruleIds, table, write } from '../support/policy-table.ts';
import { putItem } from '../support/signer.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const NOTES = 'com.example.notes';
const MODES: readonly Mode[] = ['read_only', 'ask', 'run_everything'];

test('policy.table', async (t) => {
  await t.test('every combination', async (t) => {
    const { p, judge } = await table(t);
    const call = send(post(p.slack));
    const subject = { kind: 'conversation', account: p.slack, conversation: 'C1' } as const;
    const covers = {
      none: null,
      plain: [false, false],
      tainted: [true, false],
      told: [false, true],
      both: [true, true],
    };
    const effects = { read: read(), internal: write(), external: call };
    let judged = 0;
    for (const [kind, cover] of Object.entries(covers)) {
      const id =
        cover === null
          ? null
          : p.grant({
              ...{ tool: call.tool, operation: call.operation, subject },
              ...{ coversTainted: cover[0] === true, coversDisclosure: cover[1] === true },
            });
      for (const setting of [null, 'allow', 'always_ask', 'block'] as const) {
        for (const e of Object.values(effects))
          p.item('thing_setting', `*/*/${e.tool}.${e.operation}`, setting);
        for (const mode of MODES)
          for (const attended of [1, 0])
            for (const labels of [NO_LABELS, TAINTED, PRIVATE, BOTH])
              for (const risk of [null, 'lint_failed_twice'] as const)
                for (const [effect, given] of Object.entries(effects)) {
                  const risks: Risk[] = risk === null ? [] : [risk];
                  const d = await judge({ ...given, risks }, labels, { mode, attended });
                  const want = expected({
                    mode,
                    setting,
                    cover,
                    labels,
                    floor: risk !== null,
                    attended,
                    effect,
                  });
                  const row = JSON.stringify({ kind, setting, mode, attended, labels, risk, effect });
                  assert.deepEqual([d.answer, d.floor], want, row);
                  if (d.floor) assert.deepEqual(d.choices, ['once', 'deny'], row);
                  if (d.answer === 'block') assert.deepEqual(d.choices, [], row);
                  judged += 1;
                }
      }
      if (id !== null) p.tx((t) => p.port('grants').revoke(t, id, 'test'));
    }
    assert.equal(judged, 5 * 4 * 3 * 2 * 4 * 2 * 3);
  });

  await t.test('steps', async (t) => {
    const { p, judge } = await table(t, { readOwner: () => Promise.resolve('not') });
    const everything = { mode: 'run_everything' };
    const call = send(reply(p.mail));
    const subject = call.subject;
    assert.ok(subject !== null);
    const grant = (o: Partial<Parameters<PolicyTest['grant']>[0]> = {}): string =>
      p.grant({ tool: 'fixture_send', operation: 'send', subject, ...o });

    // Step 1, with a grant, in every mode.
    const buying: Call = { ...call, risks: ['purchase'] };
    const plain = grant();
    for (const mode of MODES)
      assert.deepEqual(ruleIds(await judge(buying, NO_LABELS, { mode })), ['hard.purchase']);
    // Step 6: one fits, and allows.
    assert.equal((await judge(call)).grantId, plain);
    // Step 3 over step 6.
    assert.deepEqual(ruleIds(await judge(call, NO_LABELS, { mode: 'read_only' })), ['mode.read_only']);
    p.item('thing_setting', 'primary/*/fixture_send.send', 'block');
    assert.deepEqual(ruleIds(await judge(call)), ['setting.block']);
    // The most exact key wins.
    p.item('thing_setting', 'primary/work/fixture_send.send', 'allow');
    assert.equal((await judge(call)).answer, 'allow');
    p.item('thing_setting', 'primary/work/fixture_send.send', { any: 'thing' });
    assert.equal((await judge(call, NO_LABELS, everything)).answer, 'block', 'an unreadable setting blocks');
    p.item('thing_setting', 'primary/work/fixture_send.send', null);
    p.item('thing_setting', 'primary/*/fixture_send.send', null);

    // The same grant with one thing different.
    assert.deepEqual(ruleIds(await judge(call, NO_LABELS, { bot: 'other' })), ['bot_permission']);
    p.item('bot_permission', 'other.tools.allow', ['fixture_send']);
    assert.equal((await judge(call, NO_LABELS, { bot: 'other' })).answer, 'ask');
    assert.equal((await judge(send(reply(p.mail, 'th-2')))).answer, 'ask');
    assert.equal((await judge({ ...call, tool: 'fixture_card_send' })).answer, 'ask');
    assert.equal((await judge({ ...call, operation: 'forward', subject: null })).answer, 'ask');
    const other = await judge(call, NO_LABELS, { space: 'personal' });
    assert.deepEqual([other.answer, other.floor], ['ask', true]);
    p.tx((t) => p.port('grants').revoke(t, plain, 'test'));

    // A grant for telling covers no send.
    grant({ operation: 'disclose' });
    assert.equal((await judge(call)).answer, 'ask');
    assert.equal((await judge({ ...call, operation: 'disclose' })).answer, 'ask');

    // Step 2: a refusal names the subject, in every mode.
    p.tx((t) =>
      t
        .prepare(
          `INSERT INTO denials (id, tool, operation, subject, bot, created_at) VALUES ('d1', ?, ?, ?, ?, 0)`,
        )
        .run(['fixture_send', 'send', JSON.stringify(subject), 'primary']),
    );
    grant({ coversTainted: true, coversDisclosure: true });
    assert.deepEqual(ruleIds(await judge(call, NO_LABELS, everything)), ['denial.d1']);
    assert.equal((await judge(send(reply(p.mail, 'th-2')))).answer, 'ask');
  });

  await t.test('grants that do not count', async (t) => {
    const { p, judge } = await table(t);
    const call = send(post(p.slack));
    const at = p.clock.now();
    const subject = { kind: 'conversation', account: p.slack, conversation: 'C1' } as const;
    const bad: Record<string, Parameters<PolicyTest['grant']>[0]> = {
      'an earlier epoch': { ...call, subject, epoch: 0 },
      'its time is over': { ...call, subject, notAfter: at },
      'signed in the future': { ...call, subject, issuedAt: at + 120_000 },
      'too old': { ...call, subject, issuedAt: at - 366 * 24 * 3_600_000 },
      'another binding': { ...call, subject, binding: 2 },
      'another run': { ...call, subject, scope: 'task', runId: p.newId('run') },
      'used up': { ...call, subject, maxUses: 0 },
    };
    for (const [why, g] of Object.entries(bad)) {
      const { tool, operation, ...rest } = g;
      const only = {
        epoch: rest.epoch,
        notAfter: rest.notAfter,
        issuedAt: rest.issuedAt,
        binding: rest.binding,
      };
      const set = Object.fromEntries(
        Object.entries({ ...only, scope: rest.scope, runId: rest.runId, maxUses: rest.maxUses }).filter(
          ([, v]) => v !== undefined,
        ),
      );
      const id = p.grant({ tool, operation, subject, ...set });
      const d = await judge(call);
      assert.equal(d.answer, 'ask', why);
      p.tx((t) => p.port('grants').revoke(t, id, 'test'));
    }
    // A row that says more than what was signed.
    const narrow = p.grant({
      tool: 'fixture_send',
      operation: 'send',
      subject: { ...subject, conversation: 'C9' },
    });
    p.tx((t) =>
      t.prepare('UPDATE grants SET subject = ? WHERE id = ?').run([JSON.stringify(subject), narrow]),
    );
    assert.equal((await judge(call)).answer, 'ask');
    // Signed by a key that nobody enrolled, and by one that has been retired.
    const stranger = p.device('Stranger', { state: 'pending' });
    p.grant({ tool: 'fixture_send', operation: 'send', subject }, stranger);
    assert.equal((await judge(call)).answer, 'ask');
    p.grant({ tool: 'fixture_send', operation: 'send', subject });
    assert.equal((await judge(call)).answer, 'allow');
    p.tx((t) =>
      t.prepare("UPDATE approval_keys SET state = 'retired' WHERE key_id = ?").run([p.phone.keyId]),
    );
    assert.equal((await judge(call)).answer, 'ask');
  });

  await t.test('what cannot be judged is blocked', async (t) => {
    const { p, judge } = await table(t);
    const call = send(post(p.slack));
    const wrong: Record<string, Partial<ProposedAction>> = {
      'another account than the target': { account: p.mail },
      'no account named': { account: null },
      'an account that is not there': { account: 'acc_x', target: { ...call.target, account: 'acc_x' } },
      'another subject than the target': {
        subject: { kind: 'conversation', account: p.slack, conversation: 'C2' },
      },
      'no subject where there is one': { subject: null },
      'no intent': { intentId: '' },
      'a run that is not there': { runId: 'run_x' },
      'recipients that are no list': {
        target: { channel: 'mail', account: p.mail, to: 'a', cc: [], bcc: [] },
        account: p.mail,
      },
      'labels of another form': { labels: { untrusted: false } as unknown as Labels },
      'no bytes': { payload: 'text' as unknown as Uint8Array },
    };
    for (const [why, more] of Object.entries(wrong)) {
      const d = await p.judge(
        { run: { ...p.run(p.read((r) => String(r.prepare('SELECT id FROM runs').get()?.['id']))) } },
        call,
        more,
      );
      assert.deepEqual([d.answer, ruleIds(d)], ['block', ['hard.error']], why);
    }
    // An effect that nobody classed counts as one outside.
    const odd = await judge({ ...read(), effect: 'unknown' });
    assert.equal(odd.answer, 'ask');
    const none = await judge({ ...read(), effect: undefined as unknown as 'read' });
    assert.equal(none.answer, 'ask');
    const { rows } = p.read((r) => ({
      rows: r.prepare("SELECT 1 FROM policy_log WHERE rule_id = 'hard.error'").all(),
    }));
    assert.ok(rows.length >= Object.keys(wrong).length, 'every block is in the log');
  });

  await t.test('a child has no tool that its parent lacks', async (t) => {
    const { p, judge, w } = await table(t);
    const [parent, parentThread] = [p.newId('run'), p.thread('work', 'boss')];
    p.tx((t) => {
      t.prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, created_at)
         VALUES (?, ?, ?, 'boss', 'work', 'owner', 'ask', 1, 'needs_owner', '', 'native', 0, 0, 0, 0)`,
      ).run([parent, parent, parentThread]);
      t.prepare('UPDATE runs SET parent_id = ? WHERE id = ?').run([parent, w.run.id]);
    });
    const call = send(post(p.slack));
    assert.deepEqual(
      ruleIds(await judge(call)),
      ['parent_tools'],
      'a bot without a list may propose nothing',
    );
    p.item('bot_permission', 'boss.tools.allow', ['something_else']);
    assert.deepEqual(ruleIds(await judge(call)), ['parent_tools']);
    p.item('bot_permission', 'boss.tools.allow', ['fixture_send']);
    assert.equal((await judge(call)).answer, 'ask');
    p.item('thing_setting', 'boss/*/fixture_send.send', 'block');
    assert.deepEqual(ruleIds(await judge(call)), ['parent_tools']);
  });

  await t.test('a paused account and its suite', async (t) => {
    const { p, judge } = await table(t);
    const call = send(mail(p.mail));
    p.tx((t) => {
      t.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'work', 'suite', 'Suite', 'ok', 0, 1, 1, 1, '{}', 0)`,
      ).run([`acc_${'S'.repeat(26)}`]);
      t.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([
        ...[JSON.stringify({ connection: { suite: `acc_${'S'.repeat(26)}` } }), p.mail],
      ]);
    });
    assert.equal((await judge(call)).answer, 'ask');
    for (const id of [p.mail, `acc_${'S'.repeat(26)}`]) {
      p.tx((t) => t.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([id]));
      const d = await judge(call);
      assert.deepEqual(ruleIds(d), ['account.paused']);
      assert.equal(p.port('policy').refusalCode(d), 'paused');
      p.tx((t) => t.prepare('UPDATE accounts SET paused = 0 WHERE id = ?').run([id]));
    }
  });

  await t.test('a tool of which nobody has said what it states', async (t) => {
    const { judge } = await table(t);
    for (const mode of MODES)
      for (const effect of ['read', 'external_effect'] as const) {
        const d = await judge({ ...read(), tool: 'new_tool', effect }, NO_LABELS, { mode });
        assert.deepEqual([d.answer, ruleIds(d)], ['block', ['hard.facts']]);
      }
  });

  await t.test('a click goes by the mode only where it can reach nobody', async (t) => {
    const { judge } = await table(t);
    const click = (canShare?: boolean): Call => ({
      ...other({ tool: 'computer', operation: 'act', target: { app: NOTES }, apps: [NOTES] }),
      subject: { kind: 'app', bundleId: NOTES, nodeId: 'host' },
      ...(canShare === undefined ? {} : { canShare }),
    });
    const everything = { mode: 'run_everything' };
    assert.equal((await judge(click(false), NO_LABELS, everything)).answer, 'allow');
    assert.equal((await judge(click(false), PRIVATE, everything)).answer, 'allow');
    const asks: [string, Call, Labels, Record<string, string>][] = [
      ['an app that can share', click(true), NO_LABELS, {}],
      ['a tool that does not say', click(), NO_LABELS, {}],
      ['a tool that says it in another way', click(0 as unknown as boolean), NO_LABELS, {}],
      ['after something from outside', click(false), TAINTED, {}],
      ['a run that the owner did not start', click(false), NO_LABELS, { source: 'automation' }],
    ];
    for (const [why, call, labels, run] of asks) {
      const d = await judge(call, labels, { ...everything, ...run });
      assert.deepEqual([d.answer, d.floor], ['ask', false], why);
      assert.ok(ruleIds(d).includes('mode.computer'), why);
    }
    assert.equal((await judge(click(false))).answer, 'ask', 'the mode asks');
  });

  await t.test('a look into the account of another space is an ordinary question', async (t) => {
    const { p, judge } = await table(t);
    p.tx((t) => t.prepare("UPDATE accounts SET space = 'personal' WHERE id = ?").run([p.mail]));
    const look = (account: string): Call => ({ ...read(), account, target: { account } });
    for (const mode of MODES) {
      const d = await judge(look(p.mail), NO_LABELS, { mode });
      assert.deepEqual([d.answer, d.floor, ruleIds(d)], ['ask', false, ['other_space']], mode);
      assert.ok(d.choices.includes('never'));
    }
    assert.equal((await judge(look(p.slack))).answer, 'allow');
  });

  await t.test('of a space that stays on this Mac nothing goes to a search or a page reader', async (t) => {
    const { p, judge } = await table(t);
    const search: Call = {
      ...{ ...read(), tool: 'fixture_search', operation: 'search', target: { query: 'x' } },
      sink: { kind: 'listed_search', names: 'a search provider', query: 'x' },
    };
    const reader = open('https://a.example/', {
      ...{ given: 'unchanged', sink: { kind: 'listed_reader', names: 'a page reader' } },
    });
    const both = async (labels = NO_LABELS, run = {}): Promise<string[]> => [
      ...ruleIds(await judge(search, labels, run)),
      ...ruleIds(await judge(reader, labels, run)),
    ];
    const stays = ['setting.local_only', 'setting.local_only'];
    const free = await both();
    assert.ok(!free.includes('setting.local_only'));
    // On, though nobody signed it; and what a personal chat brought along stays as well.
    const unsigned = (value: Json): void =>
      p.tx((t) =>
        putItem(t, {
          ...{ kind: 'thing_setting', key: 'local_only.personal', value, signature: null },
          at: p.clock.now(),
        }),
      );
    unsigned(true);
    assert.deepEqual(await both(NO_LABELS, { space: 'personal' }), stays);
    assert.deepEqual(await both({ ...NO_LABELS, spaces: ['personal'] }), stays);
    assert.deepEqual(await both(), free);
    // A direct fetch goes to no provider.
    const direct = open('https://a.example/', { given: 'unchanged' });
    assert.equal((await judge(direct, NO_LABELS, { space: 'personal' })).answer, 'allow');
    unsigned(false);
    assert.deepEqual(await both(NO_LABELS, { space: 'personal' }), stays, 'off counts only as signed');
    p.item('thing_setting', 'local_only.personal', false);
    assert.deepEqual(await both(NO_LABELS, { space: 'personal' }), free);
  });
});

function expected(o: {
  mode: Mode;
  setting: string | null;
  cover: readonly boolean[] | null;
  labels: Labels;
  floor: boolean;
  attended: number;
  effect: string;
}): [Decision['answer'], boolean] {
  const external = o.effect === 'external';
  if (o.setting === 'block') return ['block', false];
  if (o.mode === 'read_only' && o.effect !== 'read') return ['block', false];
  if (o.setting === 'always_ask' || o.floor) return ['ask', true];
  if (!external) return ['allow', false];
  const starts = o.mode === 'run_everything' && o.attended === 1;
  const tainted = o.labels.untrusted && o.cover?.[0] !== true;
  // What was read from a mailbox does not belong to this conversation. A permission that does not cover it says that it
  // asks, so it does so in every mode, also where nobody untrusted had a word.
  const isOpen = o.cover === null && !o.labels.untrusted;
  const told = o.labels.private && !isOpen && o.cover?.[1] !== true;
  return [(starts || o.cover !== null) && !tainted && !told ? 'allow' : 'ask', false];
}

test('policy.settings', async (t) => {
  const { p, judge } = await table(t);
  const known = send(post(p.slack));
  const answers: unknown[] = [];
  for (const [call, name] of [
    [read(), 'fixture_read.read'],
    [known, 'fixture_send.send'],
  ] as const)
    for (const setting of ['allow', 'always_ask', 'block']) {
      p.item('thing_setting', `*/*/${name}`, setting);
      const d = await judge(call, NO_LABELS, { mode: 'run_everything' });
      answers.push([name, setting, d.answer, d.floor]);
    }
  assert.deepEqual(answers, [
    ['fixture_read.read', 'allow', 'allow', false],
    ['fixture_read.read', 'always_ask', 'ask', true],
    ['fixture_read.read', 'block', 'block', false],
    ['fixture_send.send', 'allow', 'allow', false],
    ['fixture_send.send', 'always_ask', 'ask', true],
    ['fixture_send.send', 'block', 'block', false],
  ]);
});

test('recipe_bot', async (t) => {
  const { p, judge } = await table(t);
  p.item('bot_permission', 'primary.tools.allow', ['fixture_send', 'mcp:tickets']);
  const named = await judge(send(post(p.slack)));
  assert.deepEqual([named.answer, named.floor, named.choices.includes('always')], ['ask', false, true]);
  assert.equal((await judge(mcp(p.server))).answer, 'ask');
  assert.deepEqual(ruleIds(await judge({ ...send(post(p.slack)), tool: 'fixture_card_send' })), [
    'bot_permission',
  ]);
  assert.deepEqual(ruleIds(await judge({ ...mcp(p.server), tool: 'mcp:other:create' })), ['bot_permission']);
  assert.equal((await judge(write())).answer, 'allow');
  assert.equal((await judge(read())).answer, 'allow');
  // An unreadable list names nothing.
  p.item('bot_permission', 'primary.tools.allow', 'everything');
  assert.deepEqual(ruleIds(await judge(send(post(p.slack)))), ['bot_permission']);
});

test('policy.no_model_reviews', async (t) => {
  // SEC-040: no such mode can be asked for, and none can be stored.
  assert.equal(validateMode('auto_review'), false);
  const { judge } = await table(t);
  await assert.rejects(judge(read(), NO_LABELS, { mode: 'auto_review' }), /CHECK constraint/);
});
