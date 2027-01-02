import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutomationRef, Json, MandateOffer } from '@xinu/proto';
import type { Automation, Script } from '../../src/scheduler/automation.ts';
import { registerJob } from '../../src/scheduler/registries.ts';
import type { Asked } from '../../src/scheduler/versions.ts';
import type { EffectOf, Tool } from '../../src/tools/types.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { signSheet } from '../support/mandates.ts';
import {
  DAY,
  HOUR,
  MINUTE,
  type SchedulerLab,
  id,
  jobMandate,
  schedulerLab,
  tells,
} from '../support/scheduler-lab.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';
import { triggersLab } from '../support/triggers-lab.ts';

const HOURLY = every('0 * * * *');
/** One that asks a model whenever its check says so, so it is never free. */
const asks = (o: Partial<Automation> = {}): Automation =>
  automation({
    ...{ prompt: 'Say what is new.', gate: { language: 'sh', source: 'true' }, trigger: HOURLY, ...o },
  });
const FILE = 'bots/primary/automations/shop/automation.json';
const change = (lab: SchedulerLab, from: string, to: string): void => {
  const old = lab.b.onDisk(FILE) ?? '';
  assert.ok(old.includes(from), old);
  lab.b.write(FILE, old.replace(from, to));
};
/** The signature of the owner, on the route on which an app sends it. */
const signs = (lab: SchedulerLab, items: AutomationRef[], purpose: 'enable' | 'restore' = 'enable') =>
  lab.b.signedRoute('POST /automations/enable', { kind: 'automation', items, purpose } as never, {
    beside: { clientOpId: 'op' },
  });
const isOn = (lab: SchedulerLab, slug: string): boolean => lab.stored(slug).enabled;

test('version.approved_keeps_running: an edit waits for its signature, and the version before goes on', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: false });
  await lab.make(asks());
  await lab.pass(HOUR);
  const second = lab.propose(asks({ gate: { language: 'sh', source: 'false' } }));
  assert.equal(second.free, false);
  await lab.pass(HOUR);
  assert.deepEqual(
    lab.scripts.seen.map((s) => s.script.source),
    ['true', 'true'],
  );
  const third = lab.propose(asks({ gate: { language: 'sh', source: 'exit 0' } }));
  await assert.rejects(signs(lab, [second.ref]), codeIs('approval_mismatch'), 'a newer one took its place');
  await signs(lab, [third.ref]);
  await lab.pass(HOUR);
  assert.equal(lab.scripts.seen.at(-1)?.script.source, 'exit 0');
  assert.deepEqual(lab.states(), ['gated_out', 'gated_out', 'gated_out']);
});

test('version.tools: a bot has what only works in here, and what can act outside only when the owner has put it in its list', async (t) => {
  const has = (name: string, effects: Record<string, EffectOf>): Tool => ({
    ...{ name, description: 'A tool of this test.', load: 'deferred' },
    operations: Object.fromEntries(
      Object.entries(effects).map(([op, effect]) => [
        op,
        { schema: { type: 'object' }, effect, labels: { readsPrivate: false, returnsUntrusted: false } },
      ]),
    ),
    facts: () => Promise.reject(new Error('nobody calls it here')),
    run: () => Promise.reject(new Error('nobody calls it here')),
  });
  const all = [
    has('fixture_rows', { list: 'read', write: 'internal_write' }),
    has('fixture_post', { read: 'read', send: 'external_effect' }),
    // It has a harmless name, and says itself what it does.
    has('fixture_reads', { read: 'external_effect' }),
    has('fixture_opens', { open: () => 'read' }),
  ];
  const x = await triggersLab(
    t,
    {},
    {
      wire(h) {
        h.extend('toolRegistry', (r) => {
          for (const tool of all) r.register(tool);
        });
      },
    },
  );
  await x.putBots('ada');
  const makes = (tools: string[], from: Partial<Asked> = {}) =>
    x.propose(asks({ tools }), { bot: 'ada', ...from });
  const isRefused = { code: 'invalid_argument', message: /this bot does not have/ };
  const inside = ['fixture_rows', 'fixture_rows.write', 'fixture_post.read'];
  for (const tool of inside) assert.equal(makes([tool]).free, false, tool);
  const outside = [
    ...['fixture_post', 'fixture_post.send', 'fixture_reads', 'fixture_reads.read', 'fixture_opens.open'],
    ...['mcp:notes', 'mcp:notes:list', 'fixture_none', 'fixture_none.read', 'fixture_rows.other'],
  ];
  for (const tool of outside) assert.throws(() => makes(['fixture_rows', tool]), isRefused, tool);

  // A helper has what it was given.
  x.scripts.answer = () => ({ wake: true });
  await x.makeFor('ada', asks());
  await x.pass(HOUR);
  const runId = x.runs()[0]?.id ?? assert.fail('it has not run');
  assert.equal(makes(['fixture_rows'], { runId }).free, false);
  x.b.tx((tx) => tx.prepare("UPDATE runs SET parent_id = id, link = 'spawn' WHERE id = ?").run([runId]));
  for (const tool of inside) assert.throws(() => makes([tool], { runId }), isRefused, tool);

  await x.b.right('ada.tools.allow', ['fixture_post', 'mcp:notes']);
  for (const tool of ['fixture_post', 'fixture_post.send', 'mcp:notes', 'fixture_rows'])
    assert.equal(makes([tool]).free, false, tool);
  // One that may only read gets nothing beside its list.
  await x.b.right('ada.mode', 'read_only');
  assert.throws(() => makes(['fixture_rows']), isRefused);
});

test('enable.one_signature: four with one signature, and none when one of them is not as it was shown', async (t) => {
  const lab = await schedulerLab(t);
  const slugs = ['one', 'two', 'three', 'four'];
  const refs = slugs.map((slug) => lab.propose(asks({ slug })).ref);
  const wrong = refs.map((r, i) => (i === 3 ? { ...r, digest: 'f'.repeat(64) } : r));
  await assert.rejects(signs(lab, wrong), codeIs('approval_mismatch'));
  assert.deepEqual(
    slugs.map((s) => isOn(lab, s)),
    [false, false, false, false],
  );
  await signs(lab, refs);
  assert.ok(slugs.every((s) => isOn(lab, s)));
  assert.equal(lab.b.proposals('automation').length, 0, 'their cards are over');
});

test('enable.restore: after a backup a signature ends that hold and no other, and starts nothing by itself', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: false });
  const holds = lab.b.port('holds');
  const causes = ['owner', 'budget', 'failures'] as const;
  const refs: AutomationRef[] = [];
  for (const slug of [...causes, 'off']) refs.push((await lab.make(asks({ slug }))).ref);
  lab.b.tx((x) => {
    x.prepare('UPDATE automations SET failure_count = 4, budget_hits = 1').run([]);
    for (const c of causes) holds.add(x, id(c), c);
    lab.versions.disable(x, id('off'));
    holds.add(x, 'all', 'restore');
  });
  await lab.pass(HOUR);
  await signs(lab, refs, 'restore');
  assert.deepEqual(
    causes.map((c) => lab.stored(c).holds.map((h) => h.cause)),
    causes.map((c) => [c]),
  );
  assert.deepEqual([lab.stored('off').holds, isOn(lab, 'off')], [[], false]);
  assert.deepEqual([lab.stored('owner').failures, lab.stored('owner').budgetHits], [4, 1]);
  await lab.pass(2 * HOUR, HOUR);
  assert.equal(lab.scripts.seen.length, 0);
  await signs(lab, [refs[0] ?? assert.fail()]);
  await lab.pass(HOUR);
  assert.deepEqual(
    [...new Set(lab.scripts.seen.map((j) => j.input.automation))],
    ['owner'],
    'started by its owner, and no other',
  );
  assert.equal(lab.stored('owner').failures, 0);
});

test('digest.change_stops: whatever the owner allowed it with stops it when it changes, by hand too', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: false });
  await lab.make(asks({ tools: ['fixture_send'] }));
  const old = lab.b.onDisk(FILE) ?? '';
  const now = (): Promise<unknown> =>
    lab.b.route('POST /automations/{bot}/{slug}/run', {
      ...{ params: { bot: 'primary', slug: 'shop' }, body: { clientOpId: `op${lab.b.clock.now()}` } },
    });
  for (const [from, to] of [
    ['Say what is new.', 'Send what is new.'],
    ['50000', '60000'],
    ['fixture_send', 'fixture_write'],
    ['"source": "true"', '"source": "false"'],
  ] as const) {
    change(lab, from, to);
    const { length } = lab.scripts.seen;
    await assert.rejects(now(), codeIs('conflict'), to);
    await lab.pass(HOUR);
    assert.equal(lab.scripts.seen.length, length, to);
    lab.b.write(FILE, old);
    await lab.pass(HOUR);
    assert.equal(lab.scripts.seen.length, length + 1, `${to}, and back`);
  }
  assert.equal(lab.notices('automation_changed').length, 4, 'one for each change');
});

test('digest.bot_change: the tools and the mode of its bot are a part of what was allowed', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = (j) => (j.script.source === 'true' ? { wake: false } : { result: 'nothing' });
  const slugs = ['one', 'two', 'three'];
  for (const slug of slugs) await lab.make(asks({ slug }));
  await lab.make(automation({ slug: 'free', trigger: HOURLY }));
  lab.b.tx((x) => lab.versions.disable(x, id('three')));
  const stage = () =>
    lab.b.route<{ pendingId: string; automations: AutomationRef[] }>('POST /policy/pending', {
      body: { items: [{ kind: 'bot_permission', key: 'primary.mode', value: 'read_only' }] },
    });
  const { pendingId, automations } = await stage();
  assert.deepEqual(
    automations.map((a) => a.slug).sort(),
    ['one', 'three', 'two'],
    'the free one is not asked for',
  );
  await lab.b.sign(pendingId, {
    automations: automations.filter((a) => a.slug !== 'two') as unknown as Json,
  });
  await lab.pass(HOUR);
  assert.deepEqual(lab.states('one'), ['gated_out']);
  assert.deepEqual(lab.states('two'), ['skipped'], 'the owner left it out');
  assert.deepEqual(lab.states('free'), ['nothing_to_do']);
  assert.deepEqual(
    [isOn(lab, 'three'), lab.states('three')],
    [false, []],
    'a change of its bot starts nothing',
  );
});

test('free.job: a job that needs more than nothing is not free', async (t) => {
  const runs = () => Promise.resolve({ result: 'nothing' as const });
  const lab = await schedulerLab(t, {
    wire() {
      registerJob('clean', runs, { effectOf: () => 'free' });
      registerJob('reads', runs, { effectOf: () => 'asks' });
      registerJob('silent', runs);
    },
  });
  const job = (runner: string) => ({ job: { runner, params: {} } });
  const reads = 'https://shop.example/a';
  const script: Script = { language: 'sh', source: 'get x', reads: [reads] };
  const isFree = (o: Partial<Automation>, given: string[] = []): boolean =>
    lab.b.read((r) =>
      lab.versions.free(r, automation(o), {
        ...{
          bot: 'primary',
          by: 'bot',
          labels: NO_LABELS,
        },
        given: given.map((url) => ({ url, from: 'msg_1' })),
      }),
    );
  assert.deepEqual(
    [job('clean'), job('reads'), job('silent'), { prompt: 'Write.', why: WHY }].map((o) => isFree(o)),
    [true, false, false, false],
  );
  assert.equal(isFree({ ...job('clean'), tools: ['fixture_send'] }), false);
  assert.equal(isFree({ ...job('clean'), budget: { perRunMicro: 10, perDayMicro: 10 } }), false);
  assert.deepEqual([isFree({ script }), isFree({ script }, [reads])], [false, true]);
  assert.throws(
    () => lab.propose(automation({ script }), { by: 'bot' }),
    codeIs('invalid_argument'),
    'nobody gave it',
  );
});

test('schedule.why_it_runs: under a mandate it runs as long as that counts, and is never judged free again', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: true, context: 'It is back.' });
  const mandateId = await jobMandate(lab, 'shop', 30);
  const made = lab.propose(asks(), { by: 'bot' });
  assert.equal(made.free, false);
  const [grant] = lab.b.read((r) => r.prepare('SELECT id FROM grants WHERE mandate_id = ?').all([mandateId]));
  const why = { by: 'mandate', mandateId, grantId: String(grant?.['id']) } as const;
  lab.b.tx((x) => lab.versions.install(x, id(), made.version, why));
  lab.b.worker.next.push(tells());
  await lab.pass(HOUR);
  assert.deepEqual(lab.states(), ['done']);
  const [run] = lab.b.read((r) => r.prepare('SELECT mandate FROM runs').all([]));
  assert.equal(run?.['mandate'], mandateId, 'it spends what its mandate gives');
  assert.equal(
    lab.b.read((r) =>
      lab.versions.free(r, automation({ trigger: HOURLY }), {
        ...{ bot: 'primary', by: 'bot', given: [] },
        labels: NO_LABELS,
      }),
    ),
    false,
  );

  // It waits for a quiet host, and meanwhile the owner stops the mandate.
  lab.b.host.loadPerCore = 3;
  const { length } = lab.scripts.seen;
  await lab.pass(HOUR);
  await lab.b.route('POST /mandates/{id}/stop', {
    params: { id: mandateId },
    body: { clientOpId: 'op-0003' },
  });
  await lab.pass(20 * MINUTE, MINUTE);
  lab.b.host.loadPerCore = 0;
  await lab.pass(2 * HOUR, HOUR);
  assert.equal(lab.scripts.seen.length, length);
  assert.deepEqual(
    lab.stored().holds.map((h) => h.cause),
    ['mandate'],
  );
  assert.equal(lab.runs().length, 1);
});

test('schedule.why_it_runs: one that waits past the end of its mandate does not start', async (t) => {
  const lab = await schedulerLab(t);
  const mandateId = await jobMandate(lab, 'shop', 1);
  const made = lab.propose(asks({ trigger: every('58 8 * * *') }), { by: 'bot' });
  lab.b.tx((x) =>
    lab.versions.install(x, id(), made.version, { by: 'mandate', mandateId, grantId: 'grn_1' }),
  );
  lab.b.host.loadPerCore = 3;
  await lab.pass(DAY - 2 * MINUTE);
  assert.deepEqual(lab.states(), ['due']);
  await lab.pass(12 * MINUTE, MINUTE);
  await rest();
  assert.deepEqual([lab.states(), lab.scripts.seen.length], [['skipped'], 0]);

  // It has been told that its mandate is over. Once that is signed again, the next time is news again.
  const { b } = lab;
  assert.equal(lab.stored().toldDigest, 'mandate');
  b.tx((x) => (b.port('mandates') as unknown as { upkeep(t: unknown): void }).upkeep(x));
  const { waiting } = await b.route<{ waiting: MandateOffer[] }>('GET /mandates');
  const selections = waiting.map((x) => signSheet(b.phone, x, { now: b.clock.now() }));
  await b.route('POST /mandates/confirm', { body: { clientOpId: 'op-0009', selections } });
  assert.equal(lab.stored().toldDigest, null);
});

test('schedule.why_it_runs: at the end of its mandate one notice names it, and a new signature lets it go on', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: true, context: 'It is back.' });
  const { b } = lab;
  const mandateId = await jobMandate(lab, 'shop', 1);
  const made = lab.propose(asks(), { by: 'bot' });
  b.tx((x) => lab.versions.install(x, id(), made.version, { by: 'mandate', mandateId, grantId: 'grn_1' }));
  b.worker.usual = tells();
  await lab.pass(HOUR);
  const before = lab.runs().length;
  assert.equal(before, 1);
  const upkeep = (): void =>
    b.tx((x) => (b.port('mandates') as unknown as { upkeep(t: unknown): void }).upkeep(x));
  b.clock.set(DAY);
  upkeep();
  const { length } = lab.runs();
  await lab.pass(3 * HOUR, HOUR);
  assert.equal(lab.runs().length, length, 'it stands still');
  assert.deepEqual(
    lab.stored().holds.map((h) => h.cause),
    ['mandate'],
  );
  const { name } = asks();
  assert.deepEqual(lab.notices('automation_held'), [], 'it is not said twice');
  const [said, ...more] = lab.notices('mandate_over');
  assert.ok(said?.includes(`“${name}”`) && said.includes('“Looks after the shop.”'), said);
  assert.equal(more.length, 0);

  const { waiting } = await b.route<{ waiting: MandateOffer[] }>('GET /mandates');
  await b.route('POST /mandates/confirm', {
    body: {
      clientOpId: 'op-0009',
      selections: waiting.map((x) => signSheet(b.phone, x, { now: b.clock.now() })),
    },
  });
  assert.deepEqual(lab.stored().holds, []);
  await lab.pass(HOUR);
  assert.ok(lab.runs().length > length, 'nobody has to switch it on again');
});
