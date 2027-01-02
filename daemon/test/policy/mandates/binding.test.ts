import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TermDraft } from '@xinu/proto';
import { LEE, SAM, mandateLab, reserve, spend, inQuestion } from '../../support/mandate-lab.ts';
import { registerFacts, registerStoreAccess } from '../../../src/policy/index.ts';
import { type Call, open } from '../../fakes/fixture-tools.ts';
import { rest } from '../../support/engine-start.ts';
import { TAINTED } from '../../support/policy-start.ts';

const DOLLAR = 1_000_000;

test('mandate.binding: work stands under its own sheet alone', async (t) => {
  await t.test('two that overlap, and one is spent', async (t) => {
    const lab = await mandateLab(t);
    const { p } = lab;
    const small = { modelDayMicro: DOLLAR, modelMonthMicro: 2 * DOLLAR };
    const one = await lab.made({
      purpose: 'One.',
      balance: small,
      add: [lab.thread('th-1'), lab.thread('th-2')],
    });
    const two = await lab.made({
      purpose: 'Two.',
      balance: small,
      add: [lab.thread('th-1'), lab.thread('th-3')],
    });
    const [a, b] = [await lab.bound(one), await lab.bound(two, { thread: p.thread() })];
    spend(a.ctx, DOLLAR);
    const no = reserve(a.ctx, 1);
    assert.deepEqual([no.ok, !no.ok && no.limit], [false, 'mandate_day']);
    assert.equal(lab.view(two).left.dayMicro, DOLLAR, 'nothing was charged to the other');
    assert.equal(reserve(b.ctx, DOLLAR).ok, true);
    assert.equal(await lab.answer(a, lab.replyIn('th-3')), 'ask', 'a term of the other');
    assert.equal(await lab.answer(b, lab.replyIn('th-3')), 'allow');
    // The same act stands on both: the use is that of its own.
    assert.equal((await p.act(b.ctx, lab.replyIn('th-1'))).action?.state, 'confirmed');
    const uses = (id: string): number[] => lab.view(id).terms.map((x) => x.uses);
    assert.deepEqual(
      [uses(one), uses(two)],
      [
        [0, 0],
        [1, 0],
      ],
    );
  });

  await t.test('what the owner allowed in a talk is not for it, nor the other way round', async (t) => {
    const lab = await mandateLab(t);
    const { p } = lab;
    await lab.made({ everyday: true, add: [lab.thread('th-7')] });
    const id = await lab.made({ add: [lab.thread('th-1')] });
    const [bound, talk] = [await lab.bound(id), await p.atWork({ thread: p.thread() })];
    const answers = async (w: typeof bound) => [
      await lab.answer(w, lab.replyIn('th-7')),
      await lab.answer(w, lab.replyIn('th-1')),
    ];
    assert.deepEqual(
      [await answers(bound), await answers(talk)],
      [
        ['ask', 'allow'],
        ['allow', 'ask'],
      ],
    );
    // Nor does the mode, which would let the same bot do it in a talk.
    const free = await lab.bound(id, { mode: 'run_everything', thread: p.thread() });
    const d = await p.judge(free.ctx, lab.replyIn('th-9'));
    assert.deepEqual([d.answer, d.rules.some((r) => r.ruleId === 'mandate.sheet')], ['ask', true]);
  });

  await t.test('a site is named only by the sheet under which the work stands', async (t) => {
    const lab = await mandateLab(t);
    const { p } = lab;
    const [first, second, everyday] = ['https://one.example', 'https://two.example', 'https://day.example'];
    const site = (origin: string): TermDraft => ({
      ...{ tool: 'fixture_open', operation: 'open', subject: { kind: 'site', origin } },
    });
    const one = await lab.made({ purpose: 'One.', add: [site(first)] });
    const two = await lab.made({ purpose: 'Two.', add: [site(second)] });
    await lab.made({ everyday: true, add: [site(everyday)] });
    const [a, b] = [await lab.bound(one), await lab.bound(two, { thread: p.thread() })];
    const talk = await p.atWork({ thread: p.thread() });
    /** The sites that count as the owner's choice, where a run with outside words writes an address itself. */
    const namedFor = async (w: typeof a): Promise<string[]> => {
      const named: string[] = [];
      for (const origin of [first, second, everyday]) {
        await p.judge(w.ctx, open(`${origin}/a`), { labels: TAINTED });
        const told = (p.auditRows('decision').at(-1)?.body['outward'] ?? []) as { how: string }[];
        if (told.some((o) => o.how === 'named')) named.push(origin);
      }
      return named;
    };
    assert.deepEqual(
      [await namedFor(a), await namedFor(b), await namedFor(talk)],
      [[first], [second], [everyday]],
    );
    await lab.stop(one);
    assert.deepEqual(
      [await namedFor(a), await namedFor(talk)],
      [[], [everyday]],
      'a stopped sheet names nothing',
    );
  });

  await t.test('a child of another bot may do what both allow', async (t) => {
    const lab = await mandateLab(t);
    const { p } = lab;
    const id = await lab.made({ balance: { modelDayMicro: DOLLAR, modelMonthMicro: DOLLAR } });
    const w = await lab.bound(id);
    const child = p.child(w.run.id);
    p.tx((t) => t.prepare("UPDATE runs SET bot = 'writer' WHERE id = ?").run([child]));
    assert.equal(p.run(child).mandate, id, 'it cannot forget whose work it is');
    const asChild = { run: p.run(child) };
    p.item('bot_permission', 'writer.tools.allow', ['fixture_send']);
    assert.equal((await p.judge(asChild, lab.replyIn('th-1'))).answer, 'allow');
    assert.equal((await p.judge(asChild, lab.replyIn('th-2'))).answer, 'ask', 'a thread of no term');
    p.item('bot_permission', 'writer.tools.allow', ['fixture_read']);
    assert.equal((await p.judge(asChild, lab.replyIn('th-1'))).answer, 'block');
    spend(w.ctx, DOLLAR / 2);
    assert.equal(lab.view(id).left.dayMicro, DOLLAR / 2);
  });

  await t.test('the link is made once, before anything is asked for', async (t) => {
    const lab = await mandateLab(t);
    const { p } = lab;
    const [one, two] = [await lab.made({ purpose: 'One.' }), await lab.made({ purpose: 'Two.' })];
    const w = await p.atWork();
    const bind = (id: string, runId = w.run.id): void => p.tx((t) => lab.m.bind(t, { runId }, id));
    bind(one);
    bind(one);
    assert.equal(lab.m.of(w.run.id), one);
    assert.throws(() => bind(two), { code: 'conflict' });
    const late = await p.atWork({ thread: p.thread() });
    spend(late.ctx, 5);
    assert.throws(() => bind(one, late.run.id), { code: 'conflict' }, 'what was spent stands under no sheet');
    const other = await p.atWork({ thread: p.thread('personal') });
    assert.throws(() => bind(one, other.run.id), { code: 'invalid_argument' });
    await lab.stop(two);
    const third = await p.atWork({ thread: p.thread() });
    assert.throws(() => bind(two, third.run.id), { code: 'superseded' });
  });
});

test('mandate.binding: a job that two could carry asks once, before it costs anything', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const job = (name: string): TermDraft => ({
    ...{ tool: 'fixture_other', operation: 'do' },
    subject: { kind: 'job', bot: 'primary', name },
  });
  const threadId = p.thread();
  const about = { bot: 'primary', space: 'work', threadId };
  p.tx((t) =>
    ['news', 'mail'].forEach((slug) =>
      t
        .prepare(
          `INSERT INTO automations (bot, slug, file_sha, version, enabled, priority, provenance, unread_count, failure_count,
             budget_hits, holds, space, per_run_micro, per_day_micro, created_at) VALUES ('primary', ?, 's', 1, 1, 'normal', 'user', 0, 0, 0, '[]', 'work', 1000000000, 1000000000, 0)`,
        )
        .run([slug]),
    ),
  );
  const work = (slug: string) => ({ automation: { bot: 'primary', slug } });
  const choose = (slug: string) => p.tx((t) => lab.m.choose(t, work(slug), { ...about, job: slug }));
  assert.equal(choose('news'), null, 'none names it');
  const one = await lab.made({ purpose: 'The news.', add: [job('news'), job('mail')] });
  const [link] = [
    () => p.read((r) => r.prepare('SELECT slug, mandate_id FROM automations ORDER BY slug').all([])),
  ];
  assert.deepEqual(choose('mail'), { mandateId: one });
  const two = await lab.made({
    purpose: 'More news.',
    add: [job('news'), lab.thread('x', { to: [SAM, LEE] })],
  });
  const asked = choose('news');
  assert.ok(asked !== null && 'cardId' in asked);
  assert.deepEqual(choose('news'), asked, 'one question');
  const [card] = p.cards('question');
  const options = card?.body['options'] as string[];
  assert.deepEqual([p.cards('question').length, options.length], [1, 2]);
  assert.equal(link().find((x) => x['slug'] === 'news')?.['mandate_id'], null);
  const says = async (cardId: string, deviceId: string): Promise<void> => {
    p.tx((t) =>
      t.updateCard(cardId, {
        ...{ state: 'resolved', resolvedBy: deviceId },
        body: { ...card?.body, answer: options.find((x) => x.startsWith('More')) } as never,
      }),
    );
    await rest();
  };
  // One that the owner has not called theirs decides nothing, and the work asks again when it is due.
  const other = p.device('A Mac');
  inQuestion(p, other.deviceId);
  await says(asked.cardId, other.deviceId);
  assert.equal(link().find((x) => x['slug'] === 'news')?.['mandate_id'], null);
  const anew = choose('news');
  assert.ok(anew !== null && 'cardId' in anew && anew.cardId !== asked.cardId);
  await says(anew.cardId, p.phone.deviceId);
  assert.deepEqual(
    link().map((x) => [x['slug'], x['mandate_id']]),
    [
      ['mail', one],
      ['news', two],
    ],
  );
});

test('mandate.place: a sheet names a place by what it is, and another one of the same name is another place', async (t) => {
  let place: string | undefined = 'calendar:acc_1/a';
  const lab = await mandateLab(t, {
    wire() {
      registerFacts('calendar', '*', []);
      registerStoreAccess('calendar', () =>
        Promise.resolve({
          ...{ ref: 'Work', access: 'only_owner', version: '1' },
          ...(place === undefined ? {} : { place }),
        }),
      );
    },
  });
  const call: Call = {
    ...{ tool: 'calendar', operation: 'create', effect: 'external_effect', reach: 'own' },
    ...{
      target: { title: 'Gym', account: lab.p.mail },
      account: lab.p.mail,
      subject: null,
      risks: [],
      keepsEarlier: true,
    },
    payload: new TextEncoder().encode('Gym'),
  };
  const writing = (writes: string[]): Promise<string> =>
    lab.made({
      purpose: `Writes to ${writes.join()}.`,
      reach: { uses: [], reads: [], writes, tools: [], forms: [], diskMb: 0 },
    });
  const [exact, titled] = [await writing(['calendar:acc_1/a']), await writing(['Work'])];
  const answers = async (id: string): Promise<string> => {
    const w = await lab.bound(id);
    const d = await lab.p.judge(w.ctx, call);
    await w.end();
    return d.answer === 'block' ? JSON.stringify(d.rules) : d.answer;
  };
  assert.deepEqual([await answers(exact), await answers(titled)], ['allow', 'ask']);
  place = 'calendar:acc_1/b';
  assert.deepEqual([await answers(exact), await answers(titled)], ['ask', 'ask']);
  // Of a store that has nothing but a name the name is what it is.
  place = undefined;
  assert.deepEqual([await answers(exact), await answers(titled)], ['ask', 'allow']);
});
