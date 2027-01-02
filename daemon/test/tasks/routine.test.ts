import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Automation, Watch } from '../../src/scheduler/automation.ts';
import type { RuleCheck, TaskJson } from '../../src/tasks/schema/types.ts';
import { revise } from '../../src/tasks/pick/runs.ts';
import { filesOf } from '../../src/tasks/teach/files.ts';
import { justTaught } from '../../src/tasks/teach/last.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { logOf, privateThread, reads, system, systemDay, tries } from '../systems/day.ts';
import { PRICES, pricesOf, pull } from '../systems/samples.ts';

const span = { messageId: 'msg_1', start: 0, end: 4 };
/** What a bot was taught of the prices, which a system that it has built reads each time. */
const task = (o: Partial<TaskJson> = {}): TaskJson => ({
  ...{ v: 1, id: `tsk-${'1'.repeat(26)}`, name: 'grain', title: 'Grain prices', exact: false },
  ...{ when: 'Whenever I ask for grain', notFor: [], inputs: [] },
  sources: [
    { id: 's1', label: 'the grain shop', route: 'tool', tool: { system: 'morning-prices', step: 'pull' } },
  ],
  steps: [{ n: 1, text: 'Look at the prices', source: 's1', from: [span] }],
  rules: [],
  result: { form: 'table', fields: ['price'] },
  ...{ madeBy: 'owner', taughtAt: '2026-01-02T03:04:05.000Z' },
  ...o,
});
const ofTask = (slug: string, watch?: Watch, o: Partial<Automation> = {}): Automation =>
  automation({
    ...{ slug, name: slug, task: { name: 'grain', inputs: {}, ...(watch === undefined ? {} : { watch }) } },
    ...o,
  });

/** A daemon with a system that reads the prices of a page, and the task that asks it. */
async function day(t: TestContext, more: Turn[] = []) {
  const shop: { prices: Record<string, number | string>; isBroken: boolean } = {
    prices: { Rye: 120, Oats: 130 },
    isBroken: false,
  };
  const y = await systemDay(
    t,
    [reads(PRICES), tries(pull()), system('propose', { slug: 'morning-prices' }), says('It runs.'), ...more],
    {
      sites: (web, now) =>
        web.set('example.com/prices.json', () => ({
          type: 'application/json',
          body: shop.isBroken
            ? '{"lines":[]}'
            : pricesOf(new Date(now()).toISOString().slice(0, 10), shop.prices),
        })),
    },
  );
  const { d } = y;
  assert.equal(await d.host.need('task-routines'), 'ready', logOf(d));
  const thread = await d.thread();
  const words = `Pull ${PRICES} every morning and tell me only when something matters, say under 100.`;
  assert.equal(await d.ask(thread, words), 'succeeded', logOf(d));
  const teach = (x: TaskJson | null): void => {
    d.store.tx((tx) =>
      d.host.port('homeRepo').commitIn(tx, {
        ...{ verb: x === null ? 'remove' : 'edit', origin: 'owner' },
        actor: { kind: 'owner', deviceId: d.phone.id },
        files: filesOf('primary', x ?? task(), 'personal').map((f) =>
          x === null ? { ...f, text: null } : f,
        ),
      }),
    );
  };
  teach(task());
  const app = automationApp(d.phone);
  const firings = (slug: string) =>
    d.rows('SELECT state, reason, run_id FROM occurrences WHERE automation = ? ORDER BY rowid', slug);
  /** Each firing as it ended: one that became one with another that waited is over when that one is. */
  const ended = (slug: string) =>
    d
      .rows(
        `SELECT head.state, head.reason, head.run_id FROM occurrences o
           JOIN occurrences head ON head.id = coalesce(o.folded_into, o.id)
         WHERE o.automation = ? ORDER BY o.rowid`,
        slug,
      )
      .filter((o) => !['due', 'running'].includes(String(o['state'])));
  return {
    ...{ ...y, thread, shop, teach, app, firings },
    /** The cards that a routine has put into its thread. */
    told: (): string[] => y.cards().filter((c) => c.startsWith('**Grain prices**')),
    /** One firing, until it is over. */
    async fires(slug: string): Promise<Record<string, unknown>> {
      const n = firings(slug).length;
      await app.run(slug);
      await until(`${slug} is over: ${JSON.stringify(firings(slug))}`, () => ended(slug).length > n, 60_000);
      return ended(slug).at(-1) ?? {};
    },
  };
}
type Day = Awaited<ReturnType<typeof day>>;
const holds = async (y: Day, slug: string): Promise<string> => JSON.stringify((await y.app.one(slug)).holds);
const refusal = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (e) {
    return String(e) + JSON.stringify(e);
  }
  return 'not refused';
};

test('watch-change-by-code, tool-by-hand: only the named change is told, once, and no model is asked', async (t) => {
  const y = await day(t);
  const { shop, app } = y;
  await app.on(ofTask('watch', { field: 'price', only: 'down' }));
  const view = await app.one('watch');
  assert.equal(view.form, 'code', JSON.stringify(view));
  const requests = y.d.script.seen.length;

  assert.equal((await y.fires('watch'))['state'], 'nothing_to_do', logOf(y.d));
  assert.equal((await y.fires('watch'))['state'], 'nothing_to_do');
  assert.deepEqual(y.told(), [], 'the first time and a still time tell nothing');
  shop.prices = { Rye: 90, Oats: 150 };
  await y.fires('watch');
  assert.equal(y.told().length, 1);
  assert.match(y.told()[0] ?? '', /Rye \(the grain shop\): price went down to 90, before 120/);
  assert.doesNotMatch(y.told()[0] ?? '', /Oats/, 'what went up was not asked for');
  await y.fires('watch');
  assert.equal(y.told().length, 1, 'the same price is told once');

  // A system that stands still is no "nothing changed": it is said, and said once.
  await y.state('morning-prices', 'pause');
  await y.fires('watch');
  assert.match(y.told().at(-1) ?? '', /Not checked: the grain shop/);
  await y.fires('watch');
  assert.equal(y.told().length, 2);
  assert.equal(y.d.script.seen.length, requests);
});

/** The bot has just said in its chat that it learnt the task, and the owner has written there again. Gives what they can add to. */
async function justLearnt(y: Day): Promise<() => string | null> {
  const { d, thread } = y;
  const ownersLast = (): Record<string, unknown> =>
    d.rows(
      "SELECT id, run_id FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY n DESC",
      thread,
    )[0] ?? {};
  d.store.tx((tx) => {
    tx.putMessage({
      ...{ threadId: thread, runId: String(ownersLast()['run_id']) },
      ...{ role: 'bot', source: 'bot', origin: 'agent' },
      blocks: [{ type: 'receipt', change: 'learnt', task: task().id, lines: [] }],
    });
  });
  assert.equal(await d.ask(thread, 'What is the capital of Peru?'), 'succeeded', logOf(d));
  const messageId = String(ownersLast()['id']);
  const taught = (): string | null => d.store.readTx((r) => justTaught(r, thread, messageId));
  assert.equal(taught(), task().id);
  return taught;
}

test('a task is no longer just taught once its routine has done it, by code alone too', async (t) => {
  const y = await day(t, [says('Lima.')]);
  await y.app.on(ofTask('watch', { field: 'price', only: 'down' }));
  const taught = await justLearnt(y);
  assert.equal((await y.fires('watch'))['state'], 'nothing_to_do', logOf(y.d));
  assert.deepEqual(y.d.rows('SELECT id FROM task_runs'), [], 'no model was asked');
  assert.equal(taught(), null);
});

test('a routine that does another task by now has still done the one before', async (t) => {
  const y = await day(t, [says('Lima.')]);
  const watch = { field: 'price', only: 'down' } as const;
  await y.app.on(ofTask('watch', watch));
  const oats = { id: `tsk-${'2'.repeat(26)}`, name: 'oats', title: 'Oat prices' };
  y.teach(task({ ...oats, when: 'Whenever I ask for oats' }));
  // Its card comes into this very chat, and after the receipt it would be an answer of its own. So it waits there before.
  await y.app.put(ofTask('watch', undefined, { task: { name: 'oats', inputs: {}, watch } }));
  const { waiting } = await y.app.one('watch');
  assert.ok(waiting);
  const cards = () =>
    y.d.rows("SELECT id, kind FROM cards WHERE thread_id = ? AND kind <> 'notice'", y.thread);
  const before = cards();
  const taught = await justLearnt(y);
  assert.equal((await y.fires('watch'))['state'], 'nothing_to_do', logOf(y.d));

  await y.app.enable(waiting.ref);
  const [now] = y.d.rows(
    "SELECT position FROM cursors WHERE account_id = 'aut:primary/watch' AND stream = 'task'",
  );
  assert.ok(String(now?.['position']).startsWith(oats.id), 'it does the other one from now on');
  assert.deepEqual(
    [cards(), y.d.rows('SELECT id FROM task_runs')],
    [before, []],
    'only the firing can say so',
  );
  assert.equal(taught(), null);
});

test('a price that could not be checked is no match or disappearance, and the last good price stays', async (t) => {
  const y = await day(t);
  y.teach(
    task({
      rules: [
        {
          id: 'r1',
          words: 'The price is at most 125 USD',
          from: span,
          check: { kind: 'limit', field: 'price', op: 'max', value: '125 USD' },
        },
      ],
    }),
  );
  await y.app.on(ofTask('watch', {}));
  const read = async (price: string) => {
    y.shop.prices = { Rye: price };
    await y.fires('watch');
  };
  await read('110 USD');
  await read('90 EUR');
  assert.match(y.told().at(-1) ?? '', /could not be checked/i);
  assert.doesNotMatch(y.told().at(-1) ?? '', /New:|Gone:|went down|is now/);
  await read('unknown');
  await read('95 USD');
  assert.match(y.told().at(-1) ?? '', /95 USD, before 110 USD/);
});

test('the rows of a routine keep the limits that the owner taught', async (t) => {
  const y = await day(t);
  y.teach(
    task({
      rules: [
        {
          ...{ id: 'r1', words: 'The price is at most 125', from: span },
          check: { kind: 'limit', field: 'price', op: 'max', value: '125' },
        },
      ],
    }),
  );
  await y.app.on(ofTask('table'));
  assert.equal((await y.fires('table'))['state'], 'done', logOf(y.d));
  const [card = ''] = y.told();
  assert.match(card, /Rye/);
  assert.doesNotMatch(card, /Oats/);
  assert.match(card, /left out 1 row/);
});

test('a watch compares all rows, and the limit of the owner only says which of them it tells', async (t) => {
  const y = await day(t);
  const { shop } = y;
  y.teach(
    task({
      rules: [
        {
          ...{ id: 'r1', words: 'The price is at most 125', from: span },
          check: { kind: 'limit', field: 'price', op: 'max', value: '125' },
        },
      ],
    }),
  );
  const of = (name: string): Partial<Automation> => ({ name });
  await y.app.on(ofTask('down', { field: 'price', only: 'down' }, of('down')));
  await y.app.on(ofTask('any', {}, of('any')));
  const both = async (): Promise<[down: string, any: string]> => {
    const said: string[] = [];
    for (const slug of ['down', 'any']) {
      const n = y.told().length;
      await y.fires(slug);
      said.push(y.told().slice(n).join('\n'));
    }
    return [said[0] ?? '', said[1] ?? ''];
  };
  assert.deepEqual(await both(), ['', ''], 'the first time there is nothing to compare with');

  shop.prices = { Rye: 120, Oats: 90 };
  const [down, any] = await both();
  assert.match(down, /Oats \(the grain shop\): price went down to 90, before 130/);
  assert.match(any, /Oats \(the grain shop\): price went down to 90, before 130/);
  assert.doesNotMatch(any, /New:/);

  shop.prices = { Rye: 140, Oats: 90 };
  const [up, left] = await both();
  assert.equal(up, '');
  assert.match(
    left,
    /Rye \(the grain shop\): price went up to 140, before 120\. Your rules leave it out now/,
  );
  assert.doesNotMatch(left, /Gone/);
  shop.prices = { Rye: 130, Oats: 90 };
  assert.deepEqual(await both(), ['', ''], 'beyond the limit before and after');
  shop.prices = { Oats: 90 };
  assert.deepEqual(await both(), ['', ''], 'what is left out goes without a word');
});

test('a place that stood still at the first firing has nothing new when it is read at last', async (t) => {
  const y = await day(t);
  await y.app.on(ofTask('watch', {}));
  await y.state('morning-prices', 'pause');
  await y.fires('watch');
  assert.match(y.told().at(-1) ?? '', /Not checked: the grain shop/);
  await y.state('morning-prices', 'resume');
  assert.equal((await y.fires('watch'))['state'], 'nothing_to_do', y.told().at(-1));
  y.shop.prices = { Rye: 120, Oats: 130, Barley: 80 };
  await y.fires('watch');
  assert.match(y.told().at(-1) ?? '', /New: Barley/);
  assert.doesNotMatch(y.told().at(-1) ?? '', /Rye|Oats/);
});

test('hand-back-once: a failure of the code makes one run of a model that day, and then it is told once', async (t) => {
  const y = await day(t);
  const money = { budget: { perRunMicro: 50_000, perDayMicro: 250_000 } };
  await y.app.on(ofTask('watch', {}, money));
  await y.fires('watch');
  const requests = y.d.script.seen.length;
  y.shop.isBroken = true;
  y.d.script.add(says('The shop gives another page today.'));
  await y.fires('watch');
  await until('one run was made of it', () => y.d.script.seen.length > requests, 60_000);
  assert.equal(y.d.script.seen.length, requests + 1);
  assert.match(JSON.stringify(y.d.script.seen.at(-1)), /The task “grain” failed/);
  assert.deepEqual(await holds(y, 'watch'), '[]');
  assert.equal((await y.fires('watch'))['state'], 'failed');
  const told = y.notices('automation_failed').map((n) => n.text);
  assert.equal(told.length, 1, JSON.stringify(told));
  assert.match(told[0] ?? '', /failed again after a repair\. It is tried again at its next time/);
  // What the owner set up goes on until they say otherwise (R-707), and the same failure is not told twice.
  assert.equal((await y.fires('watch'))['state'], 'failed');
  assert.deepEqual(await holds(y, 'watch'), '[]');
  assert.equal(y.notices('automation_failed').length, 1);
  assert.equal(y.d.script.seen.length, requests + 1, 'no second run on that day');
  assert.ok(!y.told().some((c) => /Gone/.test(c)), 'a page that cannot be read has lost no row');
});

test('routine-class: one place that only a model can read makes it a prompt, which knows its task', async (t) => {
  const y = await day(t);
  const { app } = y;
  const browsed = task({
    sources: [{ id: 's1', label: 'the grain shop', origin: 'https://example.com', route: 'browser' }],
  });
  y.teach(browsed);
  const money = { budget: { perRunMicro: 50_000, perDayMicro: 250_000 } };
  assert.match(await refusal(app.put(ofTask('look'))), /needs a model each time/);
  assert.match(
    await refusal(app.put(ofTask('look', {}, money))),
    /only a task that runs as code can be watched/,
  );
  for (const tools of [['mcp:elsewhere'], ['house'], ['mail']])
    assert.match(
      await refusal(app.put(ofTask('look', undefined, { ...money, tools }))),
      /only what its task uses/,
      tools[0],
    );
  await app.on(ofTask('look', undefined, { ...money, tools: ['web_fetch'] }));
  assert.equal((await app.one('look')).form, 'model');
  y.d.script.add(
    calls({ name: 'send_card', args: { op: 'text', markdown: 'Rye is 120.' } }),
    says('It is told.'),
  );
  assert.equal((await y.fires('look'))['state'], 'done', logOf(y.d));
  const seen = JSON.stringify(y.d.script.seen.at(-2));
  assert.match(seen, /Do the task `grain` that the owner has taught you/);
  assert.match(seen, /Look at the prices/, 'its steps are with it');
  assert.equal(y.d.rows('SELECT 1 FROM task_runs').length, 1);
});

test('a task that is gone holds its routine, and the same task brings it back', async (t) => {
  const y = await day(t);
  await y.app.on(ofTask('watch', {}));
  assert.deepEqual(await holds(y, 'watch'), '[]');
  y.teach(null);
  assert.match(await holds(y, 'watch'), /task/);
  y.teach(task({ id: `tsk-${'2'.repeat(26)}` }));
  assert.match(await holds(y, 'watch'), /task/, 'another task of the same name is another task');
  y.teach(task());
  assert.deepEqual(await holds(y, 'watch'), '[]');
});

test('a routine goes on however the owner words its task', async (t) => {
  const y = await day(t);
  const money = { budget: { perRunMicro: 50_000, perDayMicro: 250_000 } };
  await y.app.on(ofTask('watch', {}));
  await y.app.on(ofTask('mail', undefined, { ...money, tools: ['mail.search'] }));
  for (const text of ['Look at the order of the prices', 'Send word of the prices', 'Compare them']) {
    y.teach(task({ title: 'Grain prices', when: text, steps: [{ n: 1, text, source: 's1', from: [span] }] }));
    assert.deepEqual([await holds(y, 'watch'), await holds(y, 'mail')], ['[]', '[]'], text);
  }
  assert.equal((await y.app.one('watch')).form, 'code');
  assert.deepEqual(y.notices('automation_task_changed'), []);
  assert.deepEqual(y.notices('automation_held'), []);
});

/** With one more place, which no code can read. */
const wider = (o: Partial<TaskJson> = {}): TaskJson =>
  task({
    sources: [...task().sources, { id: 's2', label: 'the mill', route: 'by_hand' }],
    ...o,
  });

test('a task that does not fit its routine any more: the last version goes on, and one question says what changed', async (t) => {
  const y = await day(t);
  const questions = () => y.notices('automation_task_changed');
  await y.app.on(ofTask('watch', {}));
  await y.fires('watch');
  y.teach(wider());
  assert.deepEqual(await holds(y, 'watch'), '[]');
  assert.equal(questions().length, 1);
  assert.match(questions()[0]?.text ?? '', /“Grain prices” was changed, and “watch” goes on by it as it was/);
  assert.match(questions()[0]?.text ?? '', /“the mill” has no address that code can read/);
  y.shop.prices = { Rye: 90, Oats: 130 };
  assert.equal((await y.fires('watch'))['state'], 'done', logOf(y.d));
  assert.match(y.told().at(-1) ?? '', /price went down to 90/);

  // Other words for the same task ask nothing again, not after the answer either.
  y.teach(wider({ when: 'Whenever I ask for the grain' }));
  const [card] = questions();
  await y.d.phone.answer(card?.id ?? '', { action: 'go_on' });
  y.teach(wider({ when: 'Whenever grain is meant' }));
  assert.deepEqual(
    questions().map((q) => q.state),
    ['resolved'],
  );
  assert.deepEqual(await holds(y, 'watch'), '[]');

  // It takes up the task as soon as the two fit again, and a new question can be asked then.
  y.teach(task());
  y.teach(wider());
  assert.equal(questions().length, 2);
  await y.d.phone.answer(questions()[1]?.id ?? '', { action: 'stop_here' });
  assert.match(await holds(y, 'watch'), /owner/);
  y.teach(null);
  assert.match(
    await holds(y, 'watch'),
    /task/,
    'the owner has removed what it does, and still sees the list',
  );
});

test('an ordinary routine follows a correction while the model is working', async (t) => {
  const y = await day(t);
  const sources: TaskJson['sources'] = [
    { id: 's1', label: 'the grain shop', route: 'browser', origin: 'https://example.com' },
  ];
  y.teach(task({ sources }));
  await y.app.on(
    ofTask('look', undefined, {
      budget: { perRunMicro: 50_000, perDayMicro: 250_000 },
      tools: ['web_fetch', 'skill.load'],
    }),
  );
  const previous = y.d.script.script.answer;
  let changed = false;
  y.d.script.script.answer = (seen) => {
    if (!changed && JSON.stringify(seen).includes('Look at the prices')) {
      changed = true;
      const next = task({ sources, steps: [{ n: 1, text: 'Compare only rye', source: 's1', from: [span] }] });
      y.teach(next);
      y.d.store.tx((tx) => {
        const version = y.d.host
          .port('homeRepo')
          .lastChange(tx, 'bots/primary/skills/grain/task.json')?.changeId;
        assert.ok(version);
        revise(tx, { bot: 'primary', task: next.id, version });
      });
    }
    return previous?.(seen);
  };
  y.d.script.add(
    calls({
      name: 'tool_call',
      args: { op: 'call', name: 'skill', operation: 'load', args: { name: 'grain' } },
    }),
    says('Nothing to tell.'),
  );
  await y.fires('look');
  assert.equal(changed, true);
  assert.equal(y.d.rows('SELECT rev FROM task_runs ORDER BY rowid DESC LIMIT 1')[0]?.['rev'], 2);
  assert.match(JSON.stringify(y.d.script.seen.at(-1)), /Compare only rye/);
});

test('a run of a model goes by the task as it was when its routine does', async (t) => {
  const y = await day(t);
  const at = { id: 's1', label: 'the grain shop', route: 'browser' } as const;
  y.teach(task({ sources: [{ ...at, origin: 'https://example.com' }] }));
  const money = { budget: { perRunMicro: 50_000, perDayMicro: 250_000 } };
  await y.app.on(ofTask('look', undefined, { ...money, tools: ['web_fetch', 'skill.load'] }));
  y.teach(task({ steps: [{ n: 1, text: 'Ask the miller', source: 's1', from: [span] }] }));
  assert.match(y.notices('automation_task_changed')[0]?.text ?? '', /It has no site any more/);
  const previous = y.d.script.script.answer;
  let changed = false;
  y.d.script.script.answer = (seen) => {
    if (!changed && JSON.stringify(seen).includes('Look at the prices')) {
      changed = true;
      y.teach(task({ steps: [{ n: 1, text: 'Ask a different miller', source: 's1', from: [span] }] }));
    }
    return previous?.(seen);
  };
  y.d.script.add(
    calls({
      name: 'tool_call',
      args: { op: 'call', name: 'skill', operation: 'load', args: { name: 'grain' } },
    }),
    says('Nothing to tell.'),
  );
  const n = y.d.script.seen.length;
  await y.fires('look');
  assert.ok(y.d.script.seen.length > n, logOf(y.d));
  const seen = JSON.stringify(y.d.script.seen.at(-1));
  assert.equal(changed, true);
  assert.match(seen, /bot:grain/);
  assert.doesNotMatch(seen, /Ask a different miller/);
  assert.match(seen, /Look at the prices/);
  assert.doesNotMatch(seen, /Ask the miller/);
});

test('a call for a routine whose day is over ends that routine, and the daemon goes on', async (t) => {
  const y = await day(t);
  const { d } = y;
  y.teach(task({ inputs: [{ name: 'day', type: 'date', required: false }] }));
  const DAY = 86_400_000;
  const day2 = new Date(d.host.clock.now() + 2 * DAY).toISOString().slice(0, 10);
  await y.app.on(
    ofTask('trip', undefined, {
      ...{ task: { name: 'grain', inputs: { day: day2 } }, trigger: { kind: 'webhook', hook: 'trip' } },
      budget: { perRunMicro: 50_000, perDayMicro: 250_000 },
    }),
  );
  await y.app.on(ofTask('watch', {}));
  await d.waited(5 * DAY);
  const thrown: unknown[] = [];
  const noted = (e: unknown): void => void thrown.push(e);
  process.prependListener('uncaughtException', noted);
  t.after(() => process.off('uncaughtException', noted));
  d.store.tx((tx) =>
    d.host.port('fire')(tx, { bot: 'primary', slug: 'trip' }, { key: 'h:one', labels: NO_LABELS }),
  );
  await until('the call is settled', () => y.firings('trip').every((o) => o['state'] !== 'due'));
  assert.deepEqual(thrown, []);
  assert.deepEqual(
    y.firings('trip').map((o) => [o['state'], o['reason']]),
    [['skipped', 'expired']],
  );
  assert.equal((await y.app.one('trip')).enabled, false);
  assert.match(
    y.notices('automation_over')[0]?.text ?? '',
    /“trip” has ended: the day that it was for is over/,
  );
  assert.equal((await y.fires('watch'))['state'], 'nothing_to_do', 'the others go on');
});

/** The clock goes on to the next time of this routine, until what comes of that is there. */
async function byClock(y: Day, slug: string, isOver: () => boolean): Promise<void> {
  const next = Number(
    y.d.rows('SELECT next_due_at FROM automations WHERE slug = ?', slug)[0]?.['next_due_at'],
  );
  await y.d.waited(Math.max(0, next - y.d.host.clock.now()) + 1000);
  let looked = performance.now();
  await until(
    `${slug} has run`,
    () => {
      if (isOver()) return true;
      // To the daemon the computer has slept, so it lets two minutes go by before it makes up for a firing. While one is
      // at work no time passes, or its own limit would end it.
      const waits = y.d.rows(
        "SELECT 1 FROM occurrences WHERE automation = ? AND state = 'due' AND started_at IS NULL",
        slug,
      );
      if (waits.length > 0 && performance.now() - looked > 200) {
        looked = performance.now();
        void y.d.waited(121_000);
      }
      return false;
    },
    20_000,
  );
}

test('a still day with three routines of a task asks no model', async (t) => {
  const y = await day(t);
  await y.noon();
  const at = { one: '0 14 * * *', two: '0 15 * * *', three: '0 16 * * *' };
  for (const [slug, expr] of Object.entries(at)) await y.app.on(ofTask(slug, {}, { trigger: every(expr) }));
  const requests = y.d.script.seen.length;
  for (const slug of Object.keys(at))
    await byClock(y, slug, () => y.firings(slug).some((o) => o['state'] === 'nothing_to_do'));
  assert.deepEqual(y.told(), []);
  assert.equal(y.d.script.seen.length, requests);
});

/** The version in force becomes one of a talk that the phone alone reads, as when that talk has changed the system. */
async function privately(y: Day): Promise<() => void> {
  const mine = await privateThread(y.d);
  return () =>
    y.d.store.tx((tx) =>
      tx.prepare("UPDATE system_versions SET thread_id = ? WHERE slug = 'morning-prices'").run([mine]),
    );
}
const askedOf = (y: Day, host: string): string[] =>
  y.web.asked.filter((x) => x.host === host).map((x) => x.path);

const remove = (y: Day): void =>
  void y.d.store.tx((tx) =>
    tx.prepare("UPDATE systems SET state = 'removed' WHERE slug = 'morning-prices'").run([]),
  );

test('tool.private: a shared routine tells nothing of a system that a private talk has made its own', async (t) => {
  /** What the owner and the others see of a firing after the system went from them in this way. */
  const after = async (goes: (y: Day) => Promise<void>): Promise<unknown[]> => {
    const y = await day(t);
    // The system pulls the page each morning for itself, and noon may be that of the next day. Without its own clock
    // nobody but the routine can ask for the page.
    y.d.store.tx((tx) =>
      tx.prepare("UPDATE automations SET enabled = 0 WHERE slug = 'sys-morning-prices-pull'").run([]),
    );
    await y.noon();
    await y.app.on(ofTask('table', undefined, { trigger: every('0 14 * * *') }));
    const before = askedOf(y, 'example.com').length;
    await y.fires('table');
    assert.match(y.told().at(-1) ?? '', /Rye/, 'as long as it is shared');
    const [looked, told] = [askedOf(y, 'example.com').length, y.told().length];
    assert.ok(looked > before, 'each look of the routine is seen here');
    await goes(y);
    // By hand it does not begin, and the answer says why.
    const byHand = await y.app.run('table').then(() => 'begun', String);
    const failed = () => y.notices('automation_failed').map((n) => n.text);
    await byClock(y, 'table', () => failed().length > 0);
    const last = y.firings('table').at(-1);
    assert.deepEqual(y.runs(), [], 'the system did nothing for itself');
    assert.equal(askedOf(y, 'example.com').length, looked, 'and it does not run for them');
    const said = [byHand, ...y.told().slice(told), ...failed()];
    assert.ok(!said.some((c) => /Morning prices|Rye|Oats|120/i.test(c)), said.join());
    return [last?.['state'], last?.['reason'], said];
  };
  const hidden = await after(async (y) => (await privately(y))());
  assert.equal(hidden[0], 'failed');
  const gone = await after((y) => Promise.resolve(remove(y)));
  assert.deepEqual(hidden, gone, 'one that is private is to them as one that is not there');
});

test('tool.private: whether a private system is there is not to be learnt by making a routine', async (t) => {
  const y = await day(t);
  /** What the answer says, without its signature, which is another one each time. */
  const saves = (slug: string): Promise<string> =>
    y.app.put(ofTask(slug, { field: 'price', only: 'down' })).then(() => 'saved', String);
  assert.equal(await saves('shared'), 'saved');
  (await privately(y))();
  const hidden = await saves('look');
  remove(y);
  const gone = await saves('look');
  assert.match(gone, /only a task that runs as code can be watched|needs a model each time/);
  assert.equal(hidden, gone);
});

test('tool.private: one that becomes private while it is read is not told either', async (t) => {
  const y = await day(t);
  await y.app.on(ofTask('table'));
  const hide = await privately(y);
  const today = new Date(y.d.host.clock.now()).toISOString().slice(0, 10);
  let served = 0;
  y.web.set('example.com/prices.json', () => {
    served += 1;
    hide();
    return { type: 'application/json', body: pricesOf(today, { Rye: 77 }) };
  });
  await y.fires('table');
  assert.equal(served, 1, 'it was shared when the page was asked for');
  assert.ok(!y.cards().some((c) => /77/.test(c)), y.cards().at(-1));
  assert.match(y.told().at(-1) ?? '', /The system is not there any more/);
});

const siteRule = (words: string, check: RuleCheck): Partial<TaskJson> => ({
  rules: [{ id: 'r1', words, from: span, check }],
});
const SHOP = 'https://example.com';
const MILL = 'https://example.org';
/** Two pages with a price, each on a site of its own. */
const PAGES: TaskJson['sources'] = [
  { id: 's1', label: 'the grain page', origin: SHOP, page: `${SHOP}/grain`, route: 'fetch' },
  { id: 's2', label: 'Kestrel', origin: MILL, page: `${MILL}/grain`, route: 'fetch' },
];
function opens(y: Day): void {
  for (const host of ['example.com', 'example.org']) {
    y.web.set(`${host}/robots.txt`, { status: 404 });
    y.web.set(`${host}/grain`, () => ({ type: 'text/plain', body: 'Grain\n90 USD' }));
  }
}

test('routine.sites: a site that a rule forbids is asked for nothing, by a system neither', async (t) => {
  const y = await day(t);
  const never = siteRule('Never use example.com.', { kind: 'never_site', origin: SHOP });
  y.teach(task(never));
  await y.app.on(ofTask('table'));
  const before = askedOf(y, 'example.com').length;
  await y.fires('table');
  assert.match(y.told().at(-1) ?? '', /Not checked: the grain shop.*Your rule keeps it from there/);
  assert.equal(askedOf(y, 'example.com').length, before);

  // A page, too, and not even for its robots.txt. The other place is read.
  opens(y);
  y.teach(task({ ...never, sources: PAGES }));
  await y.fires('table');
  assert.match(y.told().at(-1) ?? '', /Not checked: the grain page.*Your rule keeps it from there/);
  assert.match(y.told().at(-1) ?? '', /Kestrel \| 90 USD/);
  assert.equal(askedOf(y, 'example.com').length, before);
  assert.deepEqual(y.notices('automation_asks_site'), []);
});

test('routine.sites: with "only use" no other site is asked for anything', async (t) => {
  const y = await day(t);
  opens(y);
  y.teach(
    task({ ...siteRule('Only use Kestrel.', { kind: 'only_sites', origins: [MILL] }), sources: PAGES }),
  );
  await y.app.on(ofTask('table'));
  const before = askedOf(y, 'example.com').length;
  await y.fires('table');
  assert.match(y.told().at(-1) ?? '', /Kestrel \| 90 USD/);
  assert.match(y.told().at(-1) ?? '', /Not checked: the grain page.*Your rule keeps it from there/);
  assert.equal(askedOf(y, 'example.com').length, before);
  assert.ok(askedOf(y, 'example.org').includes('/grain'));
});

test('routine.sites: a site that wants a yes waits for one card, and is read after it', async (t) => {
  const y = await day(t);
  opens(y);
  const [page] = PAGES;
  assert.ok(page);
  const asks = (words: string): TaskJson =>
    task({ ...siteRule(words, { kind: 'ask_site', origin: SHOP }), sources: [page] });
  y.teach(asks('Ask me before you use example.com.'));
  await y.app.on(ofTask('table'));
  const before = askedOf(y, 'example.com').length;
  await y.fires('table');
  await y.fires('table');
  assert.match(y.told().at(-1) ?? '', /waits for your yes before it looks there/);
  assert.equal(askedOf(y, 'example.com').length, before);
  const cards = () => y.notices('automation_asks_site');
  assert.equal(cards().length, 1, 'asked once');
  assert.match(cards()[0]?.text ?? '', /“table” would look at example\.com.*Ask me before you use/);
  await y.d.phone.answer(cards()[0]?.id ?? '', { action: 'go_on' });
  await y.fires('table');
  assert.match(y.told().at(-1) ?? '', /90 USD/);
  assert.deepEqual(askedOf(y, 'example.com').slice(before), ['/robots.txt', '/grain']);
  assert.equal(cards().length, 1);

  // The yes was to that rule. Another one asks for itself, and "Stop here" pauses the routine.
  y.teach(asks('Ask me before you open example.com.'));
  await y.fires('table');
  assert.equal(cards().length, 2);
  assert.match(y.told().at(-1) ?? '', /waits for your yes/);
  await y.d.phone.answer(cards()[1]?.id ?? '', { action: 'stop_here' });
  assert.match(await holds(y, 'table'), /owner/);
});
