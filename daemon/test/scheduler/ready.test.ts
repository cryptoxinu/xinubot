import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type {
  AutomationRef,
  AutomationsAnswer,
  JsonObject,
  ReadyAnswer,
  ReadyDone,
  ReadyWhen,
  UpcomingAnswer,
} from '@xinu/proto';
import { actionsWhere } from '../../src/engine/rows.ts';
import type { RunContext } from '../../src/engine/types.ts';
import { XinuError } from '../../src/errors.ts';
import { noticeActs } from '../../src/gateway/ports.ts';
import {
  automationText,
  fileOf,
  nameOf,
  parseAutomation,
  readAutomation,
} from '../../src/scheduler/automation.ts';
import type { Room } from '../../src/scheduler/ready/free-disk.ts';
import { IDEAS } from '../../src/scheduler/ready/ideas.ts';
import type { Filled } from '../../src/scheduler/ready/made.ts';
import { automationsWhere } from '../../src/scheduler/rows.ts';
import { cronWords } from '../../src/scheduler/words.ts';
import { cardRecord } from '../../src/store/index.ts';
import { botCards } from '../../src/tools/bot-cards.ts';
import { coreToolsModule } from '../../src/tools/core-tools.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { wireTools } from '../../src/tools/wire.ts';
import { automation } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { FakePages } from '../support/fake-pages.ts';
import { fakeModule } from '../support/fake-start.ts';
import { TAINTED, accountId } from '../support/policy-start.ts';
import { DAY, HOUR, MINUTE, NINE, type SchedulerLab, id, schedulerLab } from '../support/scheduler-lab.ts';
import type { Signer } from '../support/signer.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';
import { fakeTool } from '../support/tool-start.ts';
import { triggersLab } from '../support/triggers-lab.ts';

const GB = 1_000_000_000;
const WEB = ['price-fell', 'page-changed'];
const MAIL = ['subscription-dearer', 'receipts', 'unanswered-mails'];
const STARTERS = ['morning-brief', 'week-ahead'];

type ToolSetup = Pick<NonNullable<Parameters<typeof schedulerLab>[1]>, 'wire' | 'tools'>;

async function start(t: TestContext, o: { tools?: string[]; setup?: ToolSetup } = {}) {
  const room: Room = { free: 200 * GB, total: 500 * GB };
  const tools = o.tools ?? ['mail', 'memory', 'tracker', 'calendar'];
  const lab = await schedulerLab(t, {
    ...o.setup,
    disk: () => Promise.resolve({ ...room }),
    modules: () => [
      fakeModule('tools-of-other-lanes', {
        requires: ['toolRegistry'],
        wire(h) {
          h.extend('toolRegistry', (registry) => {
            for (const name of tools) {
              const reads = { history: {}, thread: {} };
              const operations = { search: {}, read: {}, query: {}, upsert: {}, list: {}, ...reads };
              registry.register(fakeTool(name, operations));
            }
          });
        },
      }),
    ],
  });
  const { b } = lab;
  const kept = () => b.read((r) => automationsWhere(r, '1'));
  const seeded = kept();
  const names = new Set(seeded.map(nameOf));
  let n = 0;
  const x = {
    ...{ lab, b, room, kept },
    list: async (bot?: string, by: Signer = b.phone): Promise<ReadyAnswer['ready']> => {
      const query: JsonObject = bot === undefined ? {} : { bot };
      return (await b.route<ReadyAnswer>('GET /automations/ready', { query }, b.context(by))).ready;
    },
    ids: async (bot?: string): Promise<string[]> => (await x.list(bot)).map((i) => i.id),
    async act(id: string, act: 'try' | 'on', blanks: JsonObject, bot = 'primary', by: Signer = b.phone) {
      const body = { clientOpId: `ready-${++n}`, bot, space: 'personal', act, ...blanks };
      const done = await b.route<ReadyDone>(
        'POST /automations/ready/{id}',
        { params: { id }, body },
        b.context(by),
      );
      await rest();
      return done;
    },
    async sign(ref: AutomationRef, purpose: 'enable' | 'restore' = 'enable') {
      const body = { kind: 'automation', items: [{ ...ref }], purpose };
      await b.signedRoute('POST /automations/enable', body, { beside: { clientOpId: `sign-${++n}` } });
      await rest();
    },
    async disable(slug: string) {
      await b.route('POST /automations/{bot}/{slug}/state', {
        params: { bot: 'primary', slug },
        body: { clientOpId: `disable-${++n}`, state: 'disable' },
      });
      await rest();
    },
    automations: async () => (await b.route<AutomationsAnswer>('GET /automations')).automations,
    reminders: async () =>
      (await b.route<UpcomingAnswer>('GET /reminders/upcoming', { query: { days: 60, limit: 50 } })).firings,
    added() {
      const rows = kept();
      assert.deepEqual(
        rows.filter((s) => names.has(nameOf(s))),
        seeded,
        'the starters are unchanged',
      );
      return rows.filter((s) => !names.has(nameOf(s)));
    },
    connect(space: string) {
      b.tx((t) => t.prepare('UPDATE accounts SET space = ? WHERE id = ?').run([space, accountId('mail')]));
    },
    tracker(space: string, writers: string[]) {
      b.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO collections (space, slug, schema, views, created_at) VALUES (?, 'receipts', ?, '[]', ?)
             ON CONFLICT (space, slug) DO UPDATE SET schema = excluded.schema`,
          )
          .run([space, JSON.stringify({ fields: [], private: true, writers }), b.clock.now()]),
      );
    },
  };
  return x;
}

/** What the owner could write into the first blank. */
const anyTime = (w: ReadyWhen): string => w.usual ?? '2027-03-01';
const filled = (own: Partial<Filled> = {}): Filled => ({
  ...{ at: '2027-03-01', day: 1, about: 'https://shop.example/lamp', slug: 'an-idea', space: 'personal' },
  ...{ zone: 'Europe/Berlin', now: NINE, usable: (tools: readonly string[]) => [...tools] },
  ...own,
});

test('ready.all: each of the thirteen makes something that this daemon reads, with every word it promises', () => {
  assert.equal(IDEAS.length, 13);
  assert.equal(new Set(IDEAS.map((i) => i.id)).size, 13);
  for (const i of IDEAS) {
    const about = i.about?.kind === 'link' ? 'https://shop.example/lamp' : 'the lamp';
    const made = i.make(filled({ at: anyTime(i.when), about }));
    if ('reminders' in made) {
      for (const { text } of made.reminders) assert.ok(text.includes(about), i.id);
      continue;
    }
    const { automation: a } = made;
    assert.deepEqual(readAutomation(a), a, i.id);
    assert.equal(a.provenance, 'template', i.id);
    // What asks a model says why, or begins only when code has seen a change.
    if (a.prompt !== undefined && a.trigger.kind === 'cron') assert.ok((a.why ?? '').length > 20, i.id);
    if (a.prompt !== undefined && i.about?.kind === 'text') assert.ok(a.prompt.includes(about), i.id);
    for (const need of i.needs ?? []) assert.ok(a.tools.includes(need), `${i.id} needs ${need}`);
  }
});

test('ready.offered: only what can work now is there, and what is not built is not to be had by its name either', async (t) => {
  const x = await start(t);
  const without = [...WEB, 'next-meeting', 'slack-digest', ...MAIL];
  const all = IDEAS.map((i) => i.id);
  assert.deepEqual(
    await x.ids(),
    all.filter((id) => !without.includes(id)),
    'there is a tool for mail, and mail only at work',
  );
  for (const id of [...without, 'something'])
    await assert.rejects(x.act(id, 'on', { at: '08:00' }), codeIs('not_found'), id);
  x.connect('personal');
  assert.deepEqual(
    await x.ids(),
    all.filter((id) => !WEB.includes(id) && id !== 'next-meeting' && id !== 'slack-digest'),
  );
  // Each says what it costs as it stands there.
  for (const i of await x.list()) assert.match(i.cost, /No cost|At most \d+\.\d\d USD/, i.id);
  assert.deepEqual(x.added(), [], 'to look at the list makes nothing');

  // Another bot has neither these tools nor the morning card.
  await x.b.made('ada', { spaces: ['personal'] });
  const hers = await x.ids('ada');
  assert.ok(hers.includes('birthday') && hers.includes('disk-full'));
  for (const id of ['morning-brief', ...MAIL]) assert.ok(!hers.includes(id), id);
  await assert.rejects(x.list('nobody'), codeIs('not_found'));
});

test('ready.scope: a changed space or paused connection cannot start work from a stale list', async (t) => {
  const x = await start(t);
  await assert.rejects(x.act('disk-full', 'on', { at: '20', space: 'work' }), codeIs('not_found'));
  x.connect('personal');
  assert.ok((await x.ids()).includes('receipts'));
  x.b.tx((tx) => tx.prepare("UPDATE accounts SET paused = 1 WHERE kind = 'mail'").run([]));
  for (const act of ['try', 'on'] as const)
    await assert.rejects(x.act('receipts', act, { at: '20:00' }), codeIs('not_found'));
  assert.deepEqual(x.added(), []);
});

test('ready.slack: a digest is offered with one account that works in this space, since its check names none', async (t) => {
  const x = await start(t, { tools: ['slack', 'memory'] });
  const isOffered = async () => (await x.ids()).includes('slack-digest');
  const set = (what: string, name: string) =>
    x.b.tx((tx) => tx.prepare(`UPDATE accounts SET ${what} WHERE id = ?`).run([accountId(name)]));
  assert.ok(!(await isOffered()), 'its account is at work');
  set("space = 'personal'", 'slack');
  assert.ok(await isOffered());
  set("space = 'personal', kind = 'slack'", 'mail');
  assert.ok(!(await isOffered()), 'which of the two is meant?');
  await assert.rejects(x.act('slack-digest', 'on', { at: '07:25' }), codeIs('not_found'));
  set('paused = 1', 'mail');
  assert.ok(await isOffered());
  set("state = 'needs_sign_in'", 'slack');
  assert.ok(!(await isOffered()), 'nobody is signed in');
});

test('ready.receipts: only a writer in this space can try or start it, even from an older list', async (t) => {
  const x = await start(t);
  x.connect('personal');
  const refused = async () => {
    const ids = await x.ids();
    assert.ok(!ids.includes('receipts'));
    assert.ok(ids.includes('unanswered-mails'));
    for (const act of ['try', 'on'] as const)
      await assert.rejects(x.act('receipts', act, { at: '20:00' }), codeIs('not_found'));
    assert.deepEqual(x.added(), []);
    assert.deepEqual(x.b.proposals('automation'), []);
  };
  assert.ok((await x.ids()).includes('receipts'), 'the first write can create the tracker');
  await x.b.right('primary.mode', 'read_only');
  await refused();
  await x.b.right('primary.mode', 'ask');
  x.tracker('work', []);
  assert.ok((await x.ids()).includes('receipts'));
  x.tracker('personal', ['ada']);
  await refused();
  x.tracker('personal', ['primary']);
  assert.ok((await x.act('receipts', 'on', { at: '20:00' })).sheet);
  assert.equal(x.lab.stored('receipts').enabled, false);
});

/** Exercise the registered tool with the exact sheet the owner saw before access or another brief changed. */
async function schedule(
  lab: SchedulerLab,
  operation: 'enable' | 'disable',
  slug: string,
  whileWaiting?: () => void | Promise<void>,
) {
  const { b } = lab;
  const { space } = lab.stored(slug);
  const tool =
    b
      .port('toolRegistry')
      .all()
      .find((t) => t.name === 'schedule') ?? assert.fail('schedule');
  const threadId = b.thread(space);
  const w = await b.atWork({ thread: threadId });
  const runId = w.run.id;
  const ctx: ToolContext = {
    ...{ runId, threadId, space, bot: w.run.bot, attended: true, stepId: 'stp_schedule' },
    ...{ signal: w.ctx.signal, stopping: w.ctx.signal, clock: b.clock, blobs: b.port('blobs') },
    cards: botCards({
      runId,
      threadId,
      labels: () => b.labels.read(threadId).labels,
      commit: (fn) => w.ctx.commit(fn),
    }),
    progress: () => undefined,
    commit: () => assert.fail('no step here'),
  };
  try {
    if (operation === 'disable') {
      b.tx((tx) => b.labels.add(tx, threadId, TAINTED, ctx.stepId));
      await tool.run('disable', { slug }, ctx);
      return;
    }
    const facts = (await tool.facts?.('enable', { slug }, ctx)) ?? assert.fail('no sheet');
    const { action } = await b.propose(w.ctx, {
      ...facts,
      tool: 'schedule',
      operation: 'enable',
      effect: 'external_effect',
    });
    assert.ok(action);
    assert.equal(action.target['waiting'], true);
    await whileWaiting?.();
    b.decide(action.id, 'once');
    assert.equal(b.action(action.id).state, 'approved');
    await tool.run('enable', { slug }, { ...ctx, key: action.id, approved: facts });
  } finally {
    await w.end();
  }
}

function undoStop({ b }: SchedulerLab): void {
  const code = 'automation_stopped';
  const { act } = noticeActs.get(code) ?? assert.fail('missing Undo');
  const context = b.context();
  b.tx((tx) => {
    const row = tx
      .prepare("SELECT * FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ?")
      .get([code]);
    act(tx, cardRecord(row ?? assert.fail('no stop notice')), 'undo', context);
  });
}

for (const lost of ['writer', 'mail'] as const) {
  test(`ready.receipts: manual and scheduled starts require current ${lost} access`, async (t) => {
    const x = await start(t);
    const { b, lab } = x;
    const slug = 'receipts';
    x.connect('personal');
    x.tracker('personal', ['primary']);
    const sheet = (await x.act(slug, 'on', { at: '10:00' })).sheet ?? assert.fail();
    await x.sign(sheet.ref);
    const access = (on: boolean) => {
      if (lost === 'writer') x.tracker('personal', [on ? 'primary' : 'ada']);
      else b.tx((tx) => tx.prepare('UPDATE accounts SET paused = ? WHERE id = ?').run([on ? 0 : 1, b.mail]));
    };
    const run = () =>
      b.route('POST /automations/{bot}/{slug}/run', {
        params: { bot: 'primary', slug },
        body: { clientOpId: `run-${b.clock.now()}` },
      });
    access(false);
    await assert.rejects(run(), { code: 'conflict', details: { reason: 'not_now' } });
    assert.deepEqual(lab.all(slug), []);
    await lab.pass(HOUR);
    assert.deepEqual(lab.states(slug), ['skipped']);
    assert.equal(lab.all(slug)[0]?.reason, 'receipt_access');
    assert.deepEqual(lab.runs(), []);
    assert.equal(lab.stored(slug).enabled, true);
    access(true);
    await run();
    await rest();
    assert.equal(lab.runs().length, 1);
  });

  test(`ready.receipts: schedule.enable keeps the signed version when the edit loses ${lost} access`, async (t) => {
    const x = await start(t);
    x.connect('personal');
    x.tracker('personal', ['primary']);
    const slug = 'receipts';
    const first = (await x.act(slug, 'on', { at: '20:00' })).sheet ?? assert.fail();
    await x.sign(first.ref);
    const edit = (await x.act(slug, 'on', { at: '21:00' })).sheet ?? assert.fail();
    const before = x.lab.stored(slug);
    const file = x.b.text(fileOf(id(slug)));
    await assert.rejects(
      schedule(x.lab, 'enable', slug, () => {
        if (lost === 'writer') x.tracker('personal', ['ada']);
        else x.b.tx((tx) => tx.prepare("UPDATE accounts SET paused = 1 WHERE kind = 'mail'").run([]));
      }),
      { code: 'invalid_argument', details: { field: 'tools' } },
    );
    assert.deepEqual(x.lab.stored(slug), before);
    assert.equal(x.b.text(fileOf(id(slug))), file);
    assert.deepEqual(
      x.b.read((r) => x.lab.versions.waitingSheet(r, id(slug))?.sheet.ref),
      edit.ref,
    );
  });
}

async function enabledReceipts(t: TestContext) {
  let wired!: ReturnType<typeof wireTools>;
  const x = await start(t, {
    setup: {
      wire(h) {
        wired = wireTools(h);
      },
      tools: ({ root }) => [coreToolsModule({ folder: root, toTrash: () => Promise.resolve() })],
    },
  });
  const slug = 'receipts';
  x.connect('personal');
  x.tracker('personal', ['primary']);
  const propose = async () => (await x.act(slug, 'on', { at: '20:00' })).sheet?.ref ?? assert.fail();
  const first = await propose();
  await x.sign(first);
  const { executor } = wired;
  const ask = async (ctx: RunContext) => {
    const args = { op: 'call', name: 'schedule', operation: 'enable', args: { slug } };
    const asked = await executor.call({ id: 'call_enable', name: 'tool_call', args }, ctx);
    assert.equal(asked.wait?.needs, 'approval');
    const [action] = x.b.read((r) => actionsWhere(r, 'step_id = ?', [asked.stepId]));
    assert.ok(action);
    return action;
  };
  return { x, slug, first, propose, executor, ask };
}

test('ready.receipts: schedule.enable lookup cannot confirm an identical earlier version', async (t) => {
  const { x, slug, first, propose, executor, ask } = await enabledReceipts(t);
  const { b, lab } = x;
  const edit = await propose();
  assert.equal(edit.digest, first.digest);
  assert.notEqual(edit.version, first.version);

  const w = await b.atWork({ thread: b.thread('personal') });
  try {
    const action = await ask(w.ctx);
    assert.deepEqual(action.target, { slug, version: edit.version, digest: first.digest, waiting: true });
    x.tracker('personal', ['ada']);
    b.decide(action.id, 'once');
    const [ended] = await executor.resume(w.ctx);
    const { state, stateReason } = b.action(action.id);
    assert.deepEqual([state, stateReason], ['failed', 'lookup']);
    assert.equal(ended?.result.isError, true);
    assert.equal(lab.stored(slug).approvedVersion, first.version);
    assert.deepEqual(
      b.read((r) => lab.versions.waitingSheet(r, id(slug))?.sheet.ref),
      edit,
    );
  } finally {
    await w.end();
  }
});

test('ready.receipts: schedule.enable reports a rejected restart of the enabled version', async (t) => {
  const { x, slug, first, executor, ask } = await enabledReceipts(t);
  const { b, lab } = x;
  const before = lab.stored(slug);
  assert.equal(before.enabled, true);
  const w = await b.atWork({ thread: b.thread('personal') });
  try {
    const action = await ask(w.ctx);
    assert.deepEqual(action.target, { slug, version: first.version, digest: first.digest, waiting: false });
    x.tracker('personal', ['ada']);
    b.decide(action.id, 'once');
    const [ended] = await executor.resume(w.ctx);
    const { state, stateReason } = b.action(action.id);
    assert.deepEqual([state, stateReason], ['failed', 'lookup']);
    assert.equal(ended?.result.isError, true);
    assert.deepEqual(lab.stored(slug), before);
  } finally {
    await w.end();
  }
});

test('ready.receipts: schedule.enable recovers a committed restart after losing its receipt', async (t) => {
  const { x, slug, executor, ask } = await enabledReceipts(t);
  const { b, lab } = x;
  const w = await b.atWork({ thread: b.thread('personal') });
  try {
    const action = await ask(w.ctx);
    b.decide(action.id, 'once');
    let calls = 0;
    const { effects } = w.ctx;
    const [ended] = await executor.resume({
      ...w.ctx,
      effects: {
        ...effects,
        dispatch: (key, run) =>
          effects.dispatch(key, async (...args) => {
            await run(...args);
            calls++;
            throw new Error('lost the receipt');
          }),
      },
    });
    const { state, stateReason } = b.action(action.id);
    assert.deepEqual([state, stateReason], ['confirmed', 'lookup']);
    assert.ok(ended && !ended.result.isError);
    const after = lab.stored(slug);
    assert.deepEqual(await executor.resume(w.ctx), []);
    assert.deepEqual(lab.stored(slug), after);
    assert.equal(calls, 1);
  } finally {
    await w.end();
  }
});

test('ready.receipts: Undo leaves receipts off until the bot can write again', async (t) => {
  const x = await start(t);
  x.connect('personal');
  x.tracker('personal', ['primary']);
  const sheet = (await x.act('receipts', 'on', { at: '20:00' })).sheet ?? assert.fail();
  await x.sign(sheet.ref);
  await schedule(x.lab, 'disable', 'receipts');
  x.tracker('personal', ['ada']);
  assert.throws(() => undoStop(x.lab), { code: 'invalid_argument', details: { field: 'tools' } });
  assert.equal(x.lab.stored('receipts').enabled, false);
  x.tracker('personal', ['primary']);
  undoStop(x.lab);
  assert.equal(x.lab.stored('receipts').enabled, true);
});

test('ready.receipts: restore waits for sign-in and writer access without holding up other work', async (t) => {
  const x = await start(t);
  x.connect('personal');
  x.tracker('personal', ['primary']);
  const sheet = (await x.act('receipts', 'on', { at: '20:00' })).sheet ?? assert.fail();
  await x.sign(sheet.ref);
  const other = await x.lab.make(automation());
  x.b.tx((tx) => {
    x.b.port('holds').add(tx, 'all', 'restore');
    tx.prepare("UPDATE accounts SET state = 'needs_sign_in' WHERE kind = 'mail'").run([]);
  });
  const resting = async () =>
    (await x.b.route<AutomationsAnswer>('GET /automations')).resting?.map((s) => s.ref) ?? [];
  const held = () => x.lab.stored('receipts').holds.map((h) => h.cause);
  assert.deepEqual(await resting(), [other.ref]);
  await assert.rejects(x.sign(sheet.ref, 'restore'), codeIs('invalid_argument'));
  await x.sign(other.ref, 'restore');
  assert.deepEqual(x.lab.stored(other.ref.slug).holds, []);
  assert.deepEqual(held(), ['restore']);

  x.b.tx((tx) => tx.prepare("UPDATE accounts SET state = 'ok' WHERE kind = 'mail'").run([]));
  const [shown] = await resting();
  assert.ok(shown);
  assert.deepEqual(shown, sheet.ref);
  x.tracker('personal', ['ada']);
  assert.deepEqual(await resting(), []);
  await assert.rejects(x.sign(shown, 'restore'), codeIs('invalid_argument'));
  assert.deepEqual(held(), ['restore']);
  x.tracker('personal', ['primary']);
  await x.sign(shown, 'restore');
  assert.deepEqual(held(), []);
});

test('ready.meetings: only an active calendar here is read, without permission to edit it', async (t) => {
  const x = await start(t);
  x.b.tx((tx) =>
    tx
      .prepare("UPDATE accounts SET kind = 'calendar', space = 'personal' WHERE id = ?")
      .run([accountId('mail')]),
  );
  assert.ok((await x.ids()).includes('next-meeting'));
  const { sheet } = await x.act('next-meeting', 'on', { at: '07:00' });
  assert.deepEqual(sheet?.automation['tools'], ['calendar.list', 'memory.search', 'tracker.query']);
  assert.equal((await x.automations()).find((a) => a.slug === 'next-meeting')?.enabled, false);
});

test('ready.mail: a pending sheet needs a working mailbox in its space, even on the proposal card', async (t) => {
  const x = await start(t);
  const { b, lab } = x;
  const slug = 'unanswered-mails';
  x.connect('personal');
  const ref = (await x.act(slug, 'on', { at: '10:00' })).sheet?.ref ?? assert.fail();
  const pending = () => b.read((r) => lab.versions.waitingSheet(r, id(slug))?.proposalId);
  const proposal = pending() ?? assert.fail();
  b.tx((tx) => tx.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([b.mail]));
  await assert.rejects(x.sign(ref), { code: 'invalid_argument', details: { field: 'tools' } });
  b.tx((tx) => tx.prepare("UPDATE accounts SET kind = 'mail' WHERE id = ?").run([b.slack]));
  await assert.rejects(b.accept(proposal), codeIs('invalid_argument'));
  assert.equal(pending(), proposal);
  assert.equal(lab.stored(slug).enabled, false);
  assert.equal(b.text(fileOf(id(slug))), null);

  // A different mailbox in this space suffices. The sheet names no particular account.
  b.tx((tx) => tx.prepare("UPDATE accounts SET space = 'personal' WHERE id = ?").run([b.slack]));
  await x.sign(ref);
  assert.equal(lab.stored(slug).approvedVersion, ref.version);
  assert.equal(pending(), undefined);
});

test('ready.mail: the automation itself must allow both search and read', async (t) => {
  const x = await start(t);
  x.connect('personal');
  const slug = 'unanswered-mails';
  const sheet = (await x.act(slug, 'on', { at: '10:00' })).sheet ?? assert.fail();
  const a = readAutomation(sheet.automation);
  assert.throws(() => x.lab.propose({ ...a, tools: ['mail.search'] }, { provenance: 'template' }), {
    code: 'invalid_argument',
    details: { field: 'tools' },
  });
  // A tool name alone permits all of its operations. The rest of the tools are optional.
  await x.lab.make({ ...a, tools: ['mail'] }, { provenance: 'template' });
  assert.equal(x.lab.stored(slug).enabled, true);
});

test('ready.meetings: restore needs the calendar again, but mail on the signed sheet is optional', async (t) => {
  const x = await start(t);
  const { b, lab } = x;
  const slug = 'next-meeting';
  x.connect('personal');
  b.tx((tx) =>
    tx.prepare("UPDATE accounts SET kind = 'calendar', space = 'personal' WHERE id = ?").run([b.slack]),
  );
  const sheet = (await x.act(slug, 'on', { at: '10:00' })).sheet ?? assert.fail();
  assert.deepEqual(sheet.automation['tools'], [
    'calendar.list',
    'mail.search',
    'mail.read',
    'memory.search',
    'tracker.query',
  ]);
  await x.sign(sheet.ref);
  b.tx((tx) => {
    b.port('holds').add(tx, id(slug), 'restore');
    tx.prepare("UPDATE accounts SET state = 'needs_sign_in' WHERE space = 'personal'").run([]);
  });
  const resting = async () =>
    (await b.route<AutomationsAnswer>('GET /automations')).resting?.map((s) => s.ref) ?? [];
  assert.deepEqual(await resting(), []);
  await assert.rejects(x.sign(sheet.ref, 'restore'), {
    code: 'invalid_argument',
    details: { field: 'tools' },
  });
  assert.deepEqual(
    lab.stored(slug).holds.map((h) => h.cause),
    ['restore'],
  );
  b.tx((tx) => tx.prepare("UPDATE accounts SET state = 'ok' WHERE id = ?").run([b.slack]));
  assert.deepEqual(await resting(), [sheet.ref]);
  await x.sign(sheet.ref, 'restore');
  assert.deepEqual(lab.stored(slug).holds, []);
  await lab.pass(HOUR);
  assert.equal(lab.runs().length, 1);
});

test('ready.subscriptions: losing mail blocks manual and timed starts until it returns', async (t) => {
  const x = await start(t);
  const { b, lab } = x;
  const slug = 'subscription-dearer';
  x.connect('personal');
  const ref = (await x.act(slug, 'on', { at: '10:00' })).sheet?.ref ?? assert.fail();
  await x.sign(ref);
  x.connect('work');
  const run = () =>
    b.route('POST /automations/{bot}/{slug}/run', {
      params: { bot: 'primary', slug },
      body: { clientOpId: `run-${b.clock.now()}` },
    });
  await assert.rejects(run(), { code: 'conflict', details: { reason: 'not_now' } });
  await lab.pass(HOUR);
  assert.deepEqual(lab.states(slug), ['skipped']);
  assert.equal(lab.all(slug)[0]?.reason, 'template_access');
  assert.deepEqual(lab.runs(), []);
  assert.equal(lab.stored(slug).enabled, true);
  x.connect('personal');
  await run();
  await rest();
  assert.equal(lab.runs().length, 1);
});

test('ready.web: a page needs a reader and a signed address before the first check', async (t) => {
  const pages = new FakePages();
  const { b } = await triggersLab(t, {}, { wire: (h) => h.provide('fetchPage', pages.fetch) });
  const list = await b.route<ReadyAnswer>('GET /automations/ready', { query: {} });
  for (const id of WEB) {
    const idea = list.ready.find((i) => i.id === id) ?? assert.fail(id);
    const about = 'https://shop.example/lamp';
    const body = { bot: list.bot, space: list.space, at: anyTime(idea.when), about };
    const act = (act: string) =>
      b.route<ReadyDone>('POST /automations/ready/{id}', {
        params: { id },
        body: { ...body, act, clientOpId: `${act}-${id}` },
      });
    assert.ok((await act('try')).message?.includes(about));
    assert.deepEqual((await act('on')).sheet?.addresses, [about]);
  }
  assert.ok((await b.route<AutomationsAnswer>('GET /automations')).automations.every((a) => !a.enabled));
  assert.deepEqual(pages.asked, []);
});

test('ready.tool_missing: without the tool nothing is offered that needs it', async (t) => {
  const x = await start(t, { tools: ['memory'] });
  x.connect('personal');
  const ids = await x.ids();
  for (const id of MAIL) assert.ok(!ids.includes(id), id);
});

test('ready.blanks: a blank that says nothing useful is refused by its name, and nothing is made', async (t) => {
  const x = await start(t);
  const wrong: [string, JsonObject, string][] = [
    ['week-ahead', { at: '25:00' }, 'at'],
    ['week-ahead', { at: 'soon' }, 'at'],
    ['trial-ends', { at: '2027-02-30', about: 'the film service' }, 'at'],
    ['trial-ends', { at: '2027-01-17', about: 'the film service' }, 'at'],
    ['trial-ends', { at: '2027-02-10' }, 'about'],
    ['trial-ends', { at: '2027-02-10', about: '  ' }, 'about'],
    ['disk-full', { at: '21' }, 'at'],
  ];
  for (const [id, blanks, field] of wrong)
    for (const act of ['try', 'on'] as const)
      await assert.rejects(
        x.act(id, act, blanks),
        (e: unknown) =>
          e instanceof XinuError && e.code === 'invalid_argument' && e.details?.['field'] === field,
        `${id} ${JSON.stringify(blanks)} ${act}`,
      );
  assert.deepEqual(x.added(), []);
});

test('ready.try: it shows what would come, or what the owner would ask, and keeps nothing', async (t) => {
  const x = await start(t);
  const trial = await x.act('trial-ends', 'try', { at: '2027-02-10', about: 'the film service' });
  assert.match(
    trial.shown ?? '',
    /The free trial of the film service ends on 10 February 2027.*comes .*8 February 2027 at 09:00/s,
  );
  assert.equal(
    (await x.act('disk-full', 'try', { at: '50' })).shown,
    'Your Mac has 200 GB free of 500 GB. It tells you once when less than 50 GB are left.',
  );
  const week = await x.act('week-ahead', 'try', { at: '17:00', day: 0, about: 'the house' });
  assert.equal(week.shown, undefined);
  assert.match(week.message ?? '', /^Do this once now.*“The week ahead”.*“the house”/s);
  x.connect('personal');
  const receipts = await x.act('receipts', 'try', { at: '20:00', about: 'the shop' });
  assert.match(receipts.message ?? '', /the shop.*Don’t save any rows/);
  assert.deepEqual([x.added(), x.lab.runs(), x.b.proposals()], [[], [], []]);
});

test('ready.on_model: work for a model waits for one signature on its sheet, runs then, and is shown as on', async (t) => {
  const x = await start(t);
  const done = await x.act('week-ahead', 'on', { at: '17:00', day: 5, about: 'the house' });
  const sheet = done.sheet ?? assert.fail('it needs a signature');
  assert.equal(done.line, undefined);
  for (const part of ['The week ahead', 'the house', 'dollars']) assert.ok(sheet.text.includes(part), part);
  assert.equal(sheet.when, 'every Friday at 17:00, where you are');
  assert.equal((await x.list()).find((i) => i.id === 'week-ahead')?.on, undefined, 'not before it is signed');

  await x.sign(sheet.ref);
  assert.equal((await x.automations()).find((a) => a.slug === 'ready-week-ahead')?.enabled, true);
  assert.deepEqual((await x.list()).find((i) => i.id === 'week-ahead')?.on, {
    ...{ slug: 'ready-week-ahead', when: 'every Friday at 17:00, where you are' },
  });
  // Monday morning until Friday evening.
  await x.lab.pass(4 * DAY + 9 * HOUR, HOUR);
  assert.equal(x.lab.runs().length, 1);

  // Filled in anew it is the same one, and waits again.
  const again = await x.act('week-ahead', 'on', { at: '18:00', day: 5 });
  assert.equal(again.sheet?.ref.slug, 'ready-week-ahead');
  assert.deepEqual(x.added().map(nameOf), ['primary/ready-week-ahead']);
  assert.match((await x.list()).find((i) => i.id === 'week-ahead')?.on?.when ?? '', /17:00/);
});

test('ready.starter: signing and editing both Personal templates preserves both seeded Work routines', async (t) => {
  const x = await start(t);
  const files = () => STARTERS.map((slug) => x.b.text(fileOf(id(slug))) ?? assert.fail(slug));
  const before = files();
  const morning = parseAutomation(before[0] ?? assert.fail('missing morning starter'));
  assert.deepEqual([morning.brief, morning.delivery.notify], [true, 'push']);
  for (const slug of STARTERS) {
    const starter = x.lab.stored(slug);
    assert.deepEqual([starter.provenance, starter.space, starter.enabled], ['imported', 'work', false]);
    const { sheet } = await x.act(slug, 'on', { at: '07:30' });
    const ref = sheet?.ref ?? assert.fail('it needs a signature');
    assert.equal(ref.slug, `ready-${slug}`);
    const pending = x.lab.stored(ref.slug);
    assert.deepEqual([pending.provenance, pending.space, pending.enabled], ['template', 'personal', false]);
    await x.sign(ref);
    assert.equal((await x.list()).find((i) => i.id === slug)?.on?.slug, ref.slug);
    await x.disable(ref.slug);
    const edit = (await x.act(slug, 'on', { at: '08:00' })).sheet ?? assert.fail(slug);
    assert.equal(edit.ref.slug, ref.slug);
    assert.equal(x.lab.stored(ref.slug).enabled, false, 'a new signature is needed');
    await x.sign(edit.ref);
    assert.equal(x.lab.stored(ref.slug).enabled, true);
  }
  assert.deepEqual(x.added().map(nameOf), ['primary/ready-morning-brief', 'primary/ready-week-ahead']);
  assert.deepEqual(files(), before);
});

test('ready.brief: schedule.enable refuses the pending Personal card once Work is on', async (t) => {
  const x = await start(t);
  const work = 'morning-brief';
  const personal = (await x.act(work, 'on', { at: '08:00' })).sheet?.ref ?? assert.fail();
  const starter = (await x.automations()).find((a) => a.slug === work)?.again?.ref ?? assert.fail();
  await assert.rejects(
    schedule(x.lab, 'enable', personal.slug, () => x.sign(starter)),
    { code: 'invalid_argument', details: { field: 'brief' } },
  );
  assert.equal(x.lab.stored(work).enabled, true);
  assert.equal(x.lab.stored(personal.slug).enabled, false);
  assert.equal(x.b.text(fileOf(personal)), null);
  assert.deepEqual(
    x.b.read((r) => x.lab.versions.waitingSheet(r, personal)?.sheet.ref),
    personal,
  );
});

test('ready.brief: Undo cannot restart the Work morning card while the Personal one is on', async (t) => {
  const x = await start(t);
  const work = 'morning-brief';
  const starter = (await x.automations()).find((a) => a.slug === work)?.again?.ref ?? assert.fail();
  await x.sign(starter);
  await schedule(x.lab, 'disable', work);
  assert.equal(x.lab.stored(work).enabled, false);
  const personal = (await x.act(work, 'on', { at: '08:00' })).sheet?.ref ?? assert.fail();
  await x.sign(personal);
  assert.throws(() => undoStop(x.lab), { code: 'invalid_argument', details: { field: 'brief' } });
  assert.deepEqual([x.lab.stored(work).enabled, x.lab.stored(personal.slug).enabled], [false, true]);
});

test('ready.unindexed: an older morning starter that the scheduler could not read keeps its file', async (t) => {
  const x = await start(t);
  const slug = 'morning-brief';
  const path = fileOf(id(slug));
  const starter = parseAutomation(x.b.text(path) ?? assert.fail(slug));
  const text = automationText({ ...starter, delivery: { space: 'work', notify: 'brief' } });
  x.b.tx((tx) => {
    x.lab.versions.remove(tx, id(slug), { bot: 'primary', by: 'owner', labels: NO_LABELS });
    x.b.port('homeRepo').commitIn(tx, {
      verb: 'create',
      files: [{ path, text }],
      origin: 'imported',
      actor: { kind: 'system', job: 'seed' },
    });
  });
  assert.ok(!x.kept().some((s) => s.slug === slug));
  const request = async () => (await x.act(slug, 'on', { at: '07:30' })).sheet?.ref ?? assert.fail(slug);
  assert.equal((await request()).slug, 'ready-morning-brief');
  // An older build could leave a pending template row over that same unreadable starter.
  const pending = x.lab.propose(
    { ...starter, tools: [], delivery: { space: 'personal', notify: 'push' } },
    { provenance: 'template' },
  );
  assert.equal(x.lab.stored(slug).provenance, 'template');
  await assert.rejects(x.sign(pending.ref), codeIs('approval_mismatch'));
  assert.equal(x.b.text(path), text);
  const ref = await request();
  assert.equal(ref.slug, 'ready-morning-brief');
  await x.sign(ref);
  assert.equal(x.b.text(path), text);
});

test('ready.existing_week: earlier week and morning templates keep their names through signed edits', async (t) => {
  const x = await start(t);
  for (const slug of STARTERS) {
    const idea = IDEAS.find((i) => i.id === slug) ?? assert.fail(slug);
    const made = idea.make(filled({ slug, at: '07:30', usable: () => [] }));
    if ('reminders' in made) assert.fail(slug);
    x.b.tx((tx) => x.lab.versions.remove(tx, id(slug), { bot: 'primary', by: 'owner', labels: NO_LABELS }));
    await x.lab.make(made.automation, { provenance: 'template' });
    const before = x.kept().map(nameOf);
    assert.equal((await x.list()).find((i) => i.id === slug)?.on?.slug, slug);
    const edit = (await x.act(slug, 'on', { at: '08:00' })).sheet ?? assert.fail(slug);
    assert.equal(edit.ref.slug, slug);
    await x.sign(edit.ref);
    assert.equal(x.lab.stored(slug).approvedVersion, edit.ref.version);
    assert.deepEqual(x.kept().map(nameOf), before);
  }
});

test('ready.own_kept: what the owner made themself under that name is not written over', async (t) => {
  const x = await start(t);
  await x.lab.make(automation({ slug: 'disk-full', name: 'My own' }));
  assert.equal((await x.list()).find((i) => i.id === 'disk-full')?.on, undefined);
  await assert.rejects(x.act('disk-full', 'on', { at: '50' }), codeIs('conflict'));
  assert.equal((await x.automations()).find((a) => a.slug === 'disk-full')?.name, 'My own');
  x.b.tx((tx) => x.lab.versions.disable(tx, { bot: 'primary', slug: 'disk-full' }));
  await assert.rejects(x.act('disk-full', 'on', { at: '50' }), codeIs('conflict'));
});

test('ready.birthday: each year a week before, and this year too when that week has begun', async (t) => {
  const x = await start(t);
  await x.act('birthday', 'on', { at: '1990-03-07', about: 'my sister' });
  const texts = async () => (await x.reminders()).map((f) => [f.text, new Date(f.at).toISOString()]);
  assert.deepEqual((await texts())[0], ['Birthday on 7 March: my sister.', '2027-02-28T08:00:00.000Z']);
  const due = () =>
    x
      .added()
      .map((s) => new Date(s.nextDueAt ?? assert.fail(s.slug)).toISOString())
      .sort();
  assert.deepEqual(due(), ['2027-02-28T08:00:00.000Z']);
  // It is the 18th of January: a week before the 20th is over, and three days before too.
  const soon = await x.act('birthday', 'on', { at: '2001-01-20', about: 'Ben' });
  assert.match(soon.line ?? '', /19 January 2027 at 09:00/);
  assert.deepEqual(due(), [
    '2027-01-19T08:00:00.000Z',
    '2027-02-28T08:00:00.000Z',
    '2028-01-13T08:00:00.000Z',
  ]);
  assert.match(soon.line ?? '', /every year on 13 January at 09:00.*13 January 2028/);
  assert.ok((await x.ids()).includes('birthday'), 'for the next person too');
});

test('ready.yearly_words: a day of the year is said as a day of the year', () => {
  assert.equal(cronWords('0 9 7 3 *'), 'every year on 7 March at 09:00');
  assert.equal(cronWords('0 9 * 3 *'), null);
  assert.equal(cronWords('0 9 1 1,7 *'), 'every year on 1 January and 1 July at 09:00');
});

test('ready.disk: it is told once when room runs out, and once more only after there was room again', async (t) => {
  const x = await start(t);
  const { lab, room } = x;
  assert.deepEqual(await x.act('disk-full', 'on', { at: '20' }), { line: '“The disk gets full” is on.' });
  assert.equal(lab.stored('disk-full').authority?.by, 'free');
  const told = () => lab.told('text').filter((m) => m.includes('GB free'));
  await lab.pass(3 * HOUR, HOUR);
  assert.deepEqual(told(), []);
  room.free = 19 * GB;
  await lab.pass(5 * HOUR, HOUR);
  assert.equal(told().length, 1);
  assert.match(told()[0] ?? '', /^Your Mac has 19 GB free of 500 GB\./);
  // A little above the limit and below it again is the same trouble.
  room.free = 21 * GB;
  await lab.pass(2 * HOUR, HOUR);
  room.free = 18 * GB;
  await lab.pass(2 * HOUR, HOUR);
  assert.equal(told().length, 1);
  room.free = 60 * GB;
  await lab.pass(2 * HOUR, HOUR);
  room.free = 5 * GB;
  await lab.pass(2 * HOUR, HOUR);
  assert.equal(told().length, 2);
  assert.deepEqual(lab.runs(), [], 'and no model was asked');
});

test('ready.restart: only a successful switch starts the disabled disk alert again', async (t) => {
  const x = await start(t);
  const slug = 'disk-full';
  await x.act(slug, 'on', { at: '20' });
  await x.disable(slug);
  const off = x.lab.stored(slug);
  assert.equal(off.enabled, false);
  await assert.rejects(x.act(slug, 'on', { at: '21' }), codeIs('invalid_argument'));
  assert.deepEqual(x.lab.stored(slug), off);
  assert.deepEqual(await x.act(slug, 'on', { at: '50' }), { line: '“The disk gets full” is on.' });
  assert.equal(x.lab.stored(slug).enabled, true);
  assert.equal((await x.list()).find((i) => i.id === slug)?.on?.slug, slug);
  x.room.free = 40 * GB;
  await x.lab.pass(20 * MINUTE);
  assert.ok(x.lab.told('text').some((m) => m.includes('40 GB free')));
});

test('ready.held: a pause or failure stops even a free alert until the owner signs', async (t) => {
  const x = await start(t);
  const slug = 'disk-full';
  await x.act(slug, 'on', { at: '20' });
  for (const cause of ['owner', 'failures']) {
    x.b.tx((tx) => x.b.port('holds').add(tx, id(slug), cause));
    assert.equal((await x.list()).find((i) => i.id === slug)?.on, undefined);
    const { line, sheet } = await x.act(slug, 'on', { at: '50' });
    assert.equal(line, undefined);
    assert.deepEqual(
      x.lab.stored(slug).holds.map((h) => h.cause),
      [cause],
    );
    await x.sign(sheet?.ref ?? assert.fail('it needs a signature'));
    assert.equal((await x.list()).find((i) => i.id === slug)?.on?.slug, slug);
  }
});

test('ready.private: what a talk of the phone alone made is not named to the Mac, and not written over by it', async (t) => {
  const x = await start(t);
  const { b, lab } = x;
  const mac = b.device('A Mac');
  const talk = b.thread('personal');
  b.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([b.phone.deviceId, talk]));
  await lab.make(automation({ slug: 'disk-full', name: 'Secret' }), {
    threadId: talk,
    provenance: 'template',
  });
  const onOf = async (by: Signer) => (await x.list(undefined, by)).find((i) => i.id === 'disk-full')?.on;
  assert.equal((await onOf(b.phone))?.slug, 'disk-full');
  assert.equal(await onOf(mac), undefined);
  await x.act('disk-full', 'on', { at: '50' }, 'primary', mac);
  const its = (await onOf(mac))?.slug ?? assert.fail('it is on for the Mac');
  assert.match(its, /^disk-full-[0-9a-f]{6}$/);
  assert.equal(lab.stored('disk-full').originThread, talk);
  assert.equal((await onOf(b.phone))?.slug, 'disk-full');
});
