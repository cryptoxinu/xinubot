import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Automation,
  type Trigger,
  automationText,
  parseAutomation,
  readAutomation,
} from '../../src/scheduler/automation.ts';
import { costLine } from '../../src/scheduler/cost-line.ts';
import { type Form, formOf, requireForm } from '../../src/scheduler/forms.ts';
import { WHY, automation, every } from '../support/automations.ts';

const script = { language: 'sh', source: 'echo' } as const;
const [prompt, gate] = ['Write to me about the news.', script];
const money = { budget: { perRunMicro: 30_000, perDayMicro: 150_000 } };
const page: Trigger = {
  ...{ kind: 'event_source', source: { type: 'web', url: 'https://a.example', everyMinutes: 15 } },
  ...{ extract: { type: 'text' }, state: 'changed', cooldown: 0 },
};

test('github.tools: a notice permits only a prompt without tools, even in a group', () => {
  const notice: Trigger = {
    ...{ kind: 'event_source', source: { type: 'registered', name: 'github', params: {} } },
    ...{ extract: { type: 'text' }, state: 'new_items', cooldown: 0 },
  };
  const group: Trigger = { kind: 'group', any: [page, notice] };
  for (const trigger of [notice, group]) {
    const valid = automation({ prompt, trigger });
    assert.deepEqual(parseAutomation(automationText(valid)), valid);
    for (const tool of ['github', 'github.read', 'mcp:github', 'spawn_task', 'shell', 'tool_call'])
      assert.throws(
        () => readAutomation({ ...valid, tools: [tool] }),
        /Issue and check notices cannot use tools/,
      );
    const other: Partial<Automation>[] = [
      { script },
      { task: { name: 'read', inputs: {} } },
      { job: { runner: 'other', params: {} } },
      { prompt, gate },
      { prompt, gate: { builtin: 'other', params: {} } },
      { prompt, brief: true },
    ];
    for (const work of other)
      assert.throws(
        () => readAutomation(automation({ trigger, ...work })),
        /Issue and check notices need a prompt alone/,
      );
  }
  const source = { ...notice.source, name: 'another' };
  const ordinary = automation({ prompt, trigger: { ...notice, source }, tools: ['shell'] });
  assert.deepEqual(readAutomation(ordinary), ordinary);
});

test('forms.last: a rule that was counted ends in its trigger only where a reminder has it', () => {
  const counted = (last: string): Trigger => ({ kind: 'cron', expr: '0 9 * * *', tz: 'owner', last });
  const job = { runner: 'reminder', params: {} };
  for (const last of ['2027-01-20', '2027-01-20T12:00']) {
    const a = automation({ job, trigger: counted(last) });
    assert.deepEqual(parseAutomation(automationText(a)), a);
    const others: Partial<Automation>[] = [
      { prompt, trigger: counted(last) },
      { job: { ...job, runner: 'other' }, trigger: counted(last) },
      { prompt, trigger: { kind: 'group', any: [page, counted(last)] } },
    ];
    for (const o of others)
      assert.throws(() => readAutomation(automation(o)), /only a reminder/, JSON.stringify(o));
  }
  const from: Trigger = { kind: 'cron', expr: '0 9 * * *', tz: 'owner', first: '2027-01-20' };
  assert.throws(() => readAutomation(automation({ prompt, trigger: from })), /only a reminder/);
  assert.throws(() => readAutomation(automation({ job, trigger: { ...from, first: '2027-02-30' } })), {
    code: 'invalid_argument',
  });
  for (const last of ['2027-02-30', '2027-01-20T25:00', 'soon'])
    assert.throws(() => readAutomation(automation({ job, trigger: counted(last) })), {
      code: 'invalid_argument',
    });
});

test('forms.order: code first, then a check, then a model each time', () => {
  const once: Trigger = { kind: 'once', at: 1 };
  const table: [Form, Partial<Automation>][] = [
    ['code', { script }],
    ['code', { script, ...money }],
    ['code', { script, trigger: page }],
    ['code', { script, trigger: once }],
    ['code', { job: { runner: 'reminder', params: {} } }],
    ['code', { job: { runner: 'reminder', params: {} }, trigger: once }],
    ['check', { job: { runner: 'house', params: {} }, ...money }],
    ['check', { prompt, gate }],
    ['check', { prompt, gate, trigger: every('*/5 * * * *') }],
    ['check', { prompt, gate: { builtin: 'x', params: {} } }],
    ['check', { prompt, trigger: page }],
    ['check', { prompt, trigger: { kind: 'message', account: 'acc_1', filter: [] } }],
    ['check', { prompt, trigger: { kind: 'file', path: { folderId: 'f', relPath: '' } } }],
    ['check', { prompt, trigger: { kind: 'webhook', hook: 'x' } }],
    ['check', { prompt, trigger: { kind: 'bot', bot: 'b', event: 'task_done' } }],
    ['check', { prompt, brief: true }],
    ['check', { prompt, trigger: { kind: 'group', any: [page, { kind: 'webhook', hook: 'x' }] } }],
    ['model', { prompt, trigger: { kind: 'group', any: [page, every('0 9 * * *')] } }],
    ['model', { prompt, why: WHY }],
    ['model', { prompt, why: WHY, trigger: once }],
  ];
  for (const [form, o] of table) {
    const a = readAutomation(automation(o));
    assert.equal(formOf(a, 'main'), form, JSON.stringify(o));
  }
  const refused = (o: Partial<Automation>, next?: string): void => {
    const a = automation({ prompt, ...o });
    assert.throws(
      () => requireForm(a, formOf(a, 'main')),
      (e: { code?: string; details?: { next?: string }; message: string }) =>
        e.code === 'invalid_argument' &&
        e.details?.next === next &&
        (next === undefined || /check/.test(e.message)),
      JSON.stringify(o),
    );
  };
  refused({ why: WHY, trigger: every('*/15 * * * *') }, 'check');
  refused({ why: WHY, trigger: every('0 9,21 * * *') }, 'check');
  refused({}, 'check');
  refused({ gate, trigger: every('*/4 * * * *') });
  for (const o of [{ why: WHY }, { gate, trigger: every('*/5 * * * *') }]) {
    const a = automation({ prompt, ...o });
    requireForm(a, formOf(a, 'main'));
  }
  const task = { task: { name: 'park', inputs: {} } };
  assert.throws(() => formOf(automation(task), 'main'), { code: 'unsupported' });
  assert.equal(
    formOf(automation(task), 'main', () => ({ form: 'code', reason: '' })),
    'code',
  );
});

test('cost.line: what it does in a month, and the most that it costs', () => {
  const line = (o: Partial<Automation>) => {
    const a = readAutomation(automation(o));
    return costLine(a, formOf(a, 'main'));
  };
  assert.deepEqual(line({}), {
    ...{ form: 'code', runsPerMonth: 31, modelRunsPerMonthMax: 0, monthMicroMax: 0 },
    words: 'Runs as code. No model. Nothing a month.',
  });
  const quarter = every('*/15 * * * *');
  assert.deepEqual(line({ prompt, gate, trigger: quarter, ...money }), {
    ...{ form: 'check', runsPerMonth: 2922, modelRunsPerMonthMax: 155, monthMicroMax: 4_650_000 },
    words:
      'Code checks every 15 minutes. A model runs only when the check finds something: at most 5 times a day, at most 4.65 dollars a month.',
  });
  assert.deepEqual(line({ prompt, why: WHY }), {
    ...{ form: 'model', runsPerMonth: 31, modelRunsPerMonthMax: 31, monthMicroMax: 1_550_000 },
    words: 'A model runs each time: 31 runs a month, at most 1.55 dollars a month.',
  });
  // The price list of the day is in the budget: a dearer model has a larger one.
  const months = [5, 40, 200].map(
    (cents) =>
      line({ prompt, why: WHY, budget: { perRunMicro: cents * 10_000, perDayMicro: 5 * cents * 10_000 } })
        .monthMicroMax,
  );
  assert.deepEqual(months, [1_550_000, 12_400_000, 62_000_000]);
  // A daily limit below what the runs could cost is what counts.
  const tight = { budget: { perRunMicro: 50_000, perDayMicro: 50_000 } };
  assert.equal(line({ prompt, gate, trigger: quarter, ...tight }).monthMicroMax, 1_550_000);
  assert.match(
    line({ script, ...money }).words,
    /only when it fails: at most once a day, at most 0\.93 dollars/,
  );
  assert.match(
    line({ prompt, why: WHY, trigger: { kind: 'once', at: 1 } }).words,
    /once, at most 0\.05 dollars\.$/,
  );
  // Notices from GitHub have five runs a day, however many more their money would pay for.
  const from = (name: string): Trigger => ({
    ...{ kind: 'event_source', source: { type: 'registered', name, params: {} } },
    ...{ extract: { type: 'text' }, state: 'new_items', cooldown: 0 },
  });
  const plenty = { prompt, budget: { perRunMicro: 10_000, perDayMicro: 1_000_000 } };
  const either: Trigger = { kind: 'group', any: [page, from('github')] };
  for (const trigger of [from('github'), either]) {
    const { words, ...most } = line({ ...plenty, trigger });
    assert.deepEqual(most, {
      ...{ form: 'check', runsPerMonth: 155, modelRunsPerMonthMax: 155, monthMicroMax: 1_550_000 },
    });
    assert.match(words, /at most 5 times a day, at most 1\.55 dollars a month/);
  }
  const few = { prompt, budget: { perRunMicro: 10_000, perDayMicro: 20_000 } };
  assert.equal(line({ ...few, trigger: from('github') }).modelRunsPerMonthMax, 62, 'less money, fewer runs');
  assert.equal(line({ ...plenty, trigger: from('places') }).modelRunsPerMonthMax, 3100);
  const says = (expr: string): string =>
    line({ prompt, gate, trigger: every(expr) }).words.split('.')[0] ?? '';
  assert.deepEqual(['0 * * * *', '0 */6 * * *', '0 9,13,17 * * *', '0 9 * * 1', '0 9 * * *'].map(says), [
    ...['Code checks every hour', 'Code checks every 6 hours', 'Code checks 3 times a day'],
    ...['Code checks 5 times a month', 'Code checks once a day'],
  ]);
});

test('automation.json: what has not the form is refused with the name of the field', () => {
  const text = automationText(automation({ prompt, why: WHY }));
  assert.deepEqual(parseAutomation(text), automation({ prompt, why: WHY }));
  assert.equal(automationText(parseAutomation(text)), text);
  const bad: [string, Record<string, unknown>][] = [
    ['automation', { extra: 1 }],
    ['automation', { prompt }],
    ['automation', { free: ['script'] }],
    ['automation', { slug: '../x' }],
    ['automation', { why: 'short' }],
    ['automation', { script: { language: 'py', source: 'x' } }],
    ['automation', { script: { ...script, reads: Array.from({ length: 6 }, (_, i) => `https://${i}`) } }],
    ['automation', { job: { runner: 'x', params: { a: 0.5 } }, free: ['script'] }],
    ['trigger', { trigger: { kind: 'often' } }],
    ['trigger', { trigger: { kind: 'cron', expr: '0 9 * * *', tz: 'owner', extra: 1 } }],
    ['trigger.expr', { trigger: every('0 9 * *') }],
    ['trigger.tz', { trigger: every('0 9 * * *', 'Mars/Base') }],
    ['trigger.any[0]', { trigger: { kind: 'group', any: [{ kind: 'group', any: [page, page] }, page] } }],
    ['trigger.source', { trigger: { ...page, source: { type: 'web', url: 'https://a', everyMinutes: 1 } } }],
    ['gate', { gate }],
    ['why', { why: WHY }],
    ['tools', { tools: ['web'] }],
    ['brief', { brief: true }],
    ['budget', { budget: { perRunMicro: 2, perDayMicro: 1 } }],
    ['budget', { prompt, free: ['script'], budget: { perRunMicro: 0, perDayMicro: 0 } }],
  ];
  for (const [field, o] of bad)
    assert.throws(
      () => readAutomation(automation({ ...('prompt' in o && !('free' in o) ? { script } : {}), ...o })),
      (e: { code?: string; details?: { field?: string } }) =>
        e.code === 'invalid_argument' && e.details?.field === field,
      `${field} ${JSON.stringify(o)}`,
    );
  for (const raw of ['', '[]', '{', 'null'])
    assert.throws(() => parseAutomation(raw), { code: 'invalid_argument' });
});
