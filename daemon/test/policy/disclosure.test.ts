import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Labels, MandateDraft, MandateOffer } from '@xinu/proto';
import { busyRef } from '../../src/connections/registry.ts';
import { toldTo } from '../../src/policy/disclosure.ts';
import { registerFacts, registerSubjectRule } from '../../src/policy/index.ts';
import { joinLabels } from '../../src/policy/labels.ts';
import type { Sink } from '../../src/policy/types.ts';
import { type Call, mail, mcp, open, post, read, send, subjectOfSend } from '../fakes/fixture-tools.ts';
import { sayMetric } from '../../../evals/src/say.ts';
import { BOTH, PRIVATE, type PolicyTest, TAINTED, policyStart } from '../support/policy-start.ts';
import { other, ruleIds, table, write } from '../support/policy-table.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const ALL: readonly Labels[] = [NO_LABELS, TAINTED, PRIVATE, BOTH];
const search = (query: string): Call => ({
  ...{ ...read(), tool: 'fixture_search', operation: 'search', target: { query } },
  sink: { kind: 'listed_search', names: 'a search provider', query },
});
const EVERYTHING = { mode: 'run_everything' };

test('disclosure.table', async (t) => {
  await t.test('a listed search', async (t) => {
    const { judge } = await table(t);
    for (const labels of ALL) {
      assert.equal((await judge(search('hotels in Lisbon in May'), labels)).answer, 'allow');
      // The provider cuts and logs it (L16). Nobody is asked, whatever it holds (R-268).
      for (const q of ['sam@known.example', 'call +1 (555) 010-0199', 'order 12345678', 'sizes 38 40 42 44'])
        assert.equal((await judge(search(`who is ${q}`), labels)).answer, 'allow', q);
    }
  });

  await t.test('a listed page reader is judged by its address', async (t) => {
    const { judge } = await table(t);
    const sink: Sink = { kind: 'listed_reader', names: 'a page reader' };
    for (const labels of ALL)
      assert.equal(
        (await judge(open('https://a.example/', { given: 'unchanged', sink }), labels)).answer,
        'allow',
      );
    const at = async (url: string, given: 'site' | 'none', labels: Labels): Promise<string> =>
      (await judge(open(url, { sink, given }), labels)).answer;
    assert.equal(await at('https://a.example/', 'site', TAINTED), 'allow');
    assert.equal(await at(`https://a.example/${'a'.repeat(17)}`, 'site', TAINTED), 'block');
    assert.equal(await at('https://a.example/', 'none', TAINTED), 'block');
    assert.equal(await at('https://a.example/', 'site', BOTH), 'allow');
    assert.equal(await at('https://a.example/a', 'site', BOTH), 'block');
    assert.equal(await at('https://a.example/', 'none', BOTH), 'block');
  });

  await t.test('any other place outside', async (t) => {
    const { p, judge } = await table(t);
    const typed = other({ sink: { kind: 'other', names: 'the page shop.example' } });
    for (const call of [typed, mcp(p.server), other()]) {
      const quiet = await judge(call, PRIVATE, EVERYTHING);
      assert.equal(quiet.answer, 'allow');
      const d = await judge(call, BOTH, EVERYTHING);
      assert.deepEqual([d.answer, d.covers], ['ask', ['tainted', 'disclosure']]);
      assert.deepEqual(ruleIds(d).slice(-2), ['tight.untrusted', 'tight.disclosure']);
      assert.equal((await judge(call, NO_LABELS, EVERYTHING)).answer, 'allow');
    }
    const noted = p.read((r) =>
      r.prepare("SELECT 1 FROM policy_log WHERE rule_id = 'tight.disclosure' AND answer = 'allow'").all(),
    );
    assert.equal(noted.length, 3);
    // A read of a server tells it something too, whatever the server says of itself.
    const reads = mcp(
      p.server,
      { note: 'x' },
      { effect: 'read', sink: { kind: 'own_account_read', names: '' } },
    );
    assert.equal((await judge(reads, BOTH)).answer, 'ask');
    assert.equal((await judge(reads, NO_LABELS)).answer, 'allow');
    // The owner's own account in the same space is told nothing.
    const mine = { ...read(), sink: { kind: 'own_account_read', names: 'Mail' } } as const;
    assert.equal((await judge(mine, BOTH)).answer, 'allow');
    assert.equal((await judge(write(), BOTH)).answer, 'allow');
  });

  await t.test('a grant for telling a server', async (t) => {
    const { p, judge } = await table(t);
    const subject = { kind: 'account', account: p.server } as const;
    const reads = mcp(p.server, { note: 'x' }, { effect: 'read' });
    const told = p.grant({ tool: 'mcp:tickets', operation: 'disclose', subject });
    assert.equal((await judge(reads, BOTH)).answer, 'allow');
    // It allows nothing that the server does.
    const d = await judge(mcp(p.server), BOTH, EVERYTHING);
    assert.deepEqual([d.answer, d.covers], ['ask', ['tainted']]);
    p.grant({ tool: 'mcp:tickets:create', operation: 'call', subject, coversTainted: true });
    assert.equal((await judge(mcp(p.server), BOTH)).answer, 'allow');
    p.tx((t) => p.port('grants').revoke(t, told, 'test'));
    assert.equal((await judge(mcp(p.server), BOTH)).answer, 'ask');
    // One for another server does not help.
    p.grant({ tool: 'mcp:other', operation: 'disclose', subject });
    assert.equal((await judge(reads, BOTH)).answer, 'ask');
  });

  await t.test('"Always" on a read lets the bot tell that server things, and nothing else', async (t) => {
    const p = await policyStart(t);
    const thread = p.thread();
    p.labels.threads.set(thread, { labels: BOTH, sources: [] });
    const reads = (tool: string) => ({ ...mcp(p.server, { note: 'x' }, { effect: 'read' }), tool });
    const w = await p.atWork({ thread });
    const { action } = await p.propose(w.ctx, reads('mcp:tickets:find'));
    const { body } = p.card(action?.id ?? '');
    assert.match(
      body.disclosure ?? '',
      /"Always" means: let primary send what it has read to "the ticket server"\.$/,
    );
    assert.deepEqual([body.covers, body.grant?.tool, body.grant?.operation], [[], 'mcp:tickets', 'disclose']);
    const [term] = body.selection?.terms ?? [];
    assert.deepEqual(
      [term?.grant.tool, term?.grant.operation, term?.switches],
      ['mcp:tickets', 'disclose', []],
    );
    // The chat has read what others wrote, so no term but this one may tell, and only of this server (R-156, R-539).
    const add = { tool: 'mcp:other', operation: 'disclose', subject: { kind: 'account', account: p.server } };
    const draft = { bot: 'primary', space: 'work', add: [add] } as MandateDraft;
    const edit = (more: Partial<MandateDraft>): Promise<MandateOffer> =>
      p.route('POST /mandates/pending', { body: { clientOpId: 'op-0001', draft: { ...draft, ...more } } });
    const pendingId = body.selection?.pendingId ?? '';
    const isRefused = { code: 'invalid_argument', message: /telling something private/ };
    await assert.rejects(edit({ pendingId }), isRefused);
    const mine = { ...add, tool: 'mcp:tickets' } as NonNullable<MandateDraft['add']>[number];
    await assert.rejects(edit({ pendingId, add: [{ ...mine, coversDisclosure: true }] }), isRefused);
    assert.throws(
      () =>
        p.tx((tx) =>
          p.port('mandates').stage(tx, { ...draft, everyday: true, add: [mine] }, { labels: BOTH }),
        ),
      isRefused,
      'nor this one, where it is not the question of a card',
    );
    // Nobody counts what a server is told, so it has no number that would promise it.
    const number = { code: 'invalid_argument', message: /has no number/ };
    await assert.rejects(edit({ pendingId, add: [{ ...mine, perDay: 7 }] }), number);
    // Nor may a device sign one with it, for the bot alone or for this run.
    for (const grant of [{ maxUses: 1 }, { perDay: 1 }])
      for (const choice of ['always', 'task'] as const)
        assert.throws(
          () => p.decide(action?.id ?? '', choice, { grant }),
          { code: 'approval_mismatch', message: /what a server may be told/ },
          `${choice} ${JSON.stringify(grant)}`,
        );
    p.decide(action?.id ?? '', 'always');
    // Another tool of the same server that only reads is not asked for again. One that acts is.
    const again = await p.propose(w.ctx, reads('mcp:tickets:list'));
    assert.equal(again.decision.answer, 'allow');
    assert.equal((await p.propose(w.ctx, mcp(p.server))).decision.answer, 'ask');
  });

  await t.test('the card names what goes where', async (t) => {
    const p = await policyStart(t);
    const thread = p.thread();
    p.labels.threads.set(thread, {
      labels: BOTH,
      sources: [{ stepId: 'stp_7', tool: 'mail_read', label: 'untrusted' }],
    });
    const w = await p.atWork({ thread });
    const { action } = await p.propose(w.ctx, mcp(p.server));
    const { body } = p.card(action?.id ?? '');
    assert.equal(body.taintSource, 'mail_read (stp_7)');
    assert.equal(body.disclosure, 'What was read from "mail:box" could go to "the ticket server".');
    assert.deepEqual(body.covers, ['tainted', 'disclosure']);
    assert.deepEqual([body.grant?.coversTainted, body.grant?.coversDisclosure], [false, false]);
  });
});

test('reply_grant.elsewhere', async (t) => {
  const { p, judge } = await table(t);
  const call: Call = { ...send(post(p.slack)), destination: 'slack:C1', ownRecords: ['record:C1'] };
  const from = (...privateSources: string[]): Labels => ({ ...BOTH, privateSources });
  const { subject, tool, operation } = call;
  assert.ok(subject !== null);
  const reply = p.grant({ tool, operation, subject, coversTainted: true });
  for (const known of [['slack:C1'], ['slack:C1', 'record:C1', 'memory:work']])
    assert.equal((await judge(call, from(...known))).answer, 'allow', known.join());
  const elsewhere = ['slack:C2', 'mail:box', 'tracker:people', 'memory:personal', 'memory:work:sensitive'];
  for (const source of elsewhere) {
    const d = await judge(call, from('slack:C1', source));
    assert.deepEqual([d.answer, d.covers], ['ask', ['tainted', 'disclosure']], source);
  }
  // Private content of which nobody said where it came from is nobody's own, also beside some that is known.
  const unnamed: Labels[] = [from(), joinLabels(from('slack:C1'), from())];
  for (const labels of unnamed) {
    const d = await judge(call, labels);
    assert.deepEqual([d.answer, d.covers], ['ask', ['tainted', 'disclosure']]);
  }
  // A tool that says nothing of its destination has none.
  assert.equal((await judge(send(post(p.slack)), from('slack:C1'))).answer, 'ask');
  p.tx((t) => p.port('grants').revoke(t, reply, 'test'));
  p.grant({ tool, operation, subject, coversTainted: true, coversDisclosure: true });
  for (const source of elsewhere) assert.equal((await judge(call, from('slack:C1', source))).answer, 'allow');
  p.known(p.slack, 'C3');
  assert.equal((await judge({ ...call, ...send(post(p.slack, 'C3')) }, from('mail:box'))).answer, 'ask');
});

test('reply_grant.free_busy: ordinary grants do not disclose the calendar, even free times', async (t) => {
  const { p, judge } = await table(t, {
    wire() {
      registerFacts('draft_message', 'send', []);
      registerSubjectRule('draft_message', 'send', 'slack', subjectOfSend);
    },
  });
  const call: Call = {
    ...send(post(p.slack), 'Tuesday suits me', { tool: 'draft_message' }),
    destination: 'slack:C1',
  };
  const { subject, tool, operation } = call;
  assert.ok(subject !== null);
  p.grant({ tool, operation, subject, coversTainted: true });
  const from = (...privateSources: string[]): Labels => ({ ...BOTH, privateSources });
  const [own, busy] = ['acc_calendar', busyRef('acc_calendar')];
  assert.equal((await judge(call, from('slack:C1'))).answer, 'allow');
  assert.equal((await judge(call, from('slack:C1', busy))).answer, 'ask');
  for (const source of [own, `${own}/team`]) {
    const d = await judge(call, from('slack:C1', busy, source));
    assert.deepEqual([d.answer, d.covers], ['ask', ['tainted', 'disclosure']], source);
  }
  // Another act is no answer to anybody.
  const other: Call = { ...call, tool: 'fixture_send' };
  p.grant({ tool: 'fixture_send', operation, subject, coversTainted: true });
  assert.equal((await judge(other, from('slack:C1', busy))).answer, 'ask');
});

test('own_voice.policy: the voice of a drafted message is no excuse for any other act', async (t) => {
  const { p, judge } = await table(t);
  const call: Call = { ...send(post(p.slack)), destination: 'slack:C1' };
  const { subject, tool, operation } = call;
  assert.ok(subject !== null);
  p.grant({ tool, operation, subject });
  const from = (...privateSources: string[]): Labels => ({ ...PRIVATE, privateSources });
  assert.equal((await judge(call, from('slack:C1'))).answer, 'allow');
  const d = await judge(call, from('slack:C1', 'voice:work-partner'), {}, { ownVoice: 'work-partner' });
  assert.deepEqual([d.answer, d.covers], ['ask', ['disclosure']]);
});

test('told_before.policy: what the owner told exactly these people is known to them, and to nobody else', async (t) => {
  const { p, judge } = await table(t);
  const [sam, kim] = ['sam@known.example', 'kim@known.example'];
  const replyTo = { threadId: 't-1', messageId: 'm-1' };
  const call: Call = {
    ...send(mail(p.mail, { to: [sam], cc: [kim], replyTo })),
    destination: `${p.mail}/t-1`,
    threadPeople: [sam, kim],
    repliedTo: [sam, kim],
  };
  const { subject, tool, operation } = call;
  assert.ok(subject !== null);
  p.grant({ tool, operation, subject, coversTainted: true });
  const from = (...privateSources: string[]): Labels => ({ ...BOTH, privateSources });
  // Whichever line they stand in, and however the address is written.
  assert.equal(
    (await judge(call, from(`${p.mail}/t-1`, toldTo(p.mail, ['KIM@Known.example', sam])))).answer,
    'allow',
  );
  for (const [what, source] of [
    ['one of them had it', toldTo(p.mail, [sam])],
    ['one more had it', toldTo(p.mail, [sam, kim, 'lee@known.example'])],
    ['from another account', toldTo(p.slack, [sam, kim])],
    ['of the account', p.mail],
  ] as const) {
    const d = await judge(call, from(`${p.mail}/t-1`, source));
    assert.deepEqual([d.answer, d.covers], ['ask', ['tainted', 'disclosure']], what);
  }
});

/** Everything that the Work comms bot does before lunch, and how often it asks. */
async function morning(
  p: PolicyTest,
  o: { disclosure?: boolean; query?: string; conversation?: string } = {},
): Promise<number> {
  const thread = p.thread();
  p.labels.threads.set(thread, { labels: { ...BOTH, privateSources: ['slack:C2'] }, sources: [] });
  p.known(p.slack, 'C1', 'C2');
  p.grant({
    ...{
      tool: 'fixture_send',
      operation: 'send',
      coversTainted: true,
      coversDisclosure: o.disclosure ?? true,
    },
    subject: { kind: 'conversation', account: p.slack, conversation: 'C1' },
  });
  const w = await p.atWork({ thread });
  const reader: Sink = { kind: 'listed_reader', names: 'a page reader' };
  const reply = send(post(p.slack, o.conversation ?? 'C1'), 'On it.');
  const steps: Call[] = [
    ...Array.from({ length: 6 }, (_, i) => read(`/slack/C${i}`)),
    write({ target: { card: 'digest' } }),
    ...['release checklist template', o.query ?? 'pricing page examples', 'lisbon office hours'].map(search),
    ...['https://a.example/1', 'https://b.example/2', 'https://new.example/3'].map((u) =>
      open(u, { given: 'unchanged' }),
    ),
    open('https://c.example/4', { given: 'unchanged', sink: reader }),
    ...[1, 2].map((row) => write({ target: { tracker: 'launch', row } })),
    { ...reply, destination: `slack:${o.conversation ?? 'C1'}` },
  ];
  for (const step of steps) await p.act(w.ctx, step);
  return p.events('approval.requested').length;
}

test('morning.zero_prompts', async (t) => {
  const variants: [string, Parameters<typeof morning>[1], number][] = [
    ['as it is', {}, 0],
    ['the grant does not cover disclosure', { disclosure: false }, 1],
    ['a query holds a telephone number', { query: 'who has +1 555 010 0199' }, 0],
    ['a conversation it never wrote to', { conversation: 'C9' }, 1],
  ];
  for (const [name, o, prompts] of variants)
    await t.test(name, async (t) => {
      const asked = await morning(await policyStart(t), o);
      // Each variant asks as often as it should, or `morning.prompts` counts what is too many.
      sayMetric(t, 'morning.prompts', Math.abs(asked - prompts));
      assert.equal(asked, prompts);
    });
});
