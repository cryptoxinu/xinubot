import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Proposed } from '../../../src/tasks/rules/acts.ts';
import { type HeldTask, verdictOf } from '../../../src/tasks/rules/before.ts';
import { NOT_BEGUN, type Progress } from '../../../src/tasks/rules/order.ts';
import type { RuleCheck, TaskJson, TaskSource, TaskStep } from '../../../src/tasks/schema/types.ts';
import type { Reached } from '../../../src/tasks/rules/progress.ts';
import { stepIds } from '../../../src/tasks/teach/keep-parts.ts';
import { checkFor } from '../../../src/tasks/teach/checks.ts';
import { TASK_ID } from '../words.ts';

// What each kind of check says to a call, by the facts of the call alone. What it says holds whatever the policy allows.

const KESTREL = 'https://kestrel.example';
const SOURCES: TaskSource[] = [
  { id: 'kestrel', label: 'Kestrel', origin: KESTREL, route: 'browser' },
  { id: 'wayline', label: 'Wayline', origin: 'https://www.wayline.example', route: 'browser' },
  {
    id: 'shop',
    label: 'Rondo',
    origin: 'https://rondo.example',
    route: 'interface',
    connection: 'acc_rondo',
  },
];
const from = { messageId: 'msg_1', start: 0, end: 1 };
const taskOf = (
  rules: readonly (string | [string, RuleCheck])[],
  more: Partial<TaskJson> = {},
): TaskJson => ({
  ...{
    v: 1,
    id: TASK_ID,
    name: 'trips',
    title: 'Trips',
    when: 'trips',
    notFor: [],
    inputs: [],
    sources: SOURCES,
  },
  ...{
    steps: [],
    exact: false,
    result: { form: 'text' },
    madeBy: 'owner',
    taughtAt: '2026-01-01T00:00:00.000Z',
  },
  rules: rules.map((r, i) => {
    const [words, check] = typeof r === 'string' ? [r, checkFor(r, SOURCES)] : r;
    return { id: `r${i + 1}`, words, from, ...(check === undefined ? {} : { check }) };
  }),
  ...more,
});
const call = (o: Partial<Proposed>): Proposed => ({
  ...{ tool: 'browser', operation: 'act', effect: 'external_effect', risks: [], subject: null, target: {} },
  ...{ account: null, payload: new Uint8Array(), ...o },
});
const open = (url: string): Proposed => {
  const { origin } = new URL(url);
  const target = { url };
  return call({
    tool: 'web_fetch',
    operation: 'fetch',
    effect: 'read',
    subject: { kind: 'site', origin },
    target,
  });
};
/** What another page shows as a part of itself. */
const inFrame = (url: string): Proposed => {
  const p = open(url);
  return { ...p, tool: 'browser', operation: 'open', target: { url, frame: true } };
};
const press = (control: string, o: Partial<Proposed> = {}): Proposed =>
  call({ target: { origin: KESTREL, control }, ...o });
const ofServer = (name: string, account = 'acc_1'): Proposed =>
  call({
    tool: `mcp:shop:${name}`,
    operation: 'call',
    account,
    target: { account },
    payload: Buffer.from('{}'),
  });
const search = (query: string): Proposed =>
  call({
    ...{ tool: 'web_search', operation: 'search', effect: 'read', target: { query } },
    ...{ subject: { kind: 'site', origin: 'https://search.example' } },
    sink: { kind: 'listed_search', names: 'search', query },
  });

/** The row of a run whose steps are so far. */
const reachedBy = ({ steps }: TaskJson, { over, at }: Progress): Reached => {
  const ids = stepIds(steps);
  const idOf = (n: number): string => ids[steps.findIndex((s) => s.n === n)] ?? '';
  return {
    ...{ steps: [...over].map((n) => ({ id: idOf(n), state: 'done' as const })), sources: [] },
    ...(at === undefined ? {} : { at: idOf(at) }),
  };
};
const says = (task: TaskJson, p: Proposed, o: { asked?: string[]; progress?: Progress } = {}): string => {
  const held: HeldTask = { json: task, reached: reachedBy(task, o.progress ?? NOT_BEGUN) };
  const v = verdictOf([held], p, (_, origin) => o.asked?.includes(origin) === true);
  return v.is === 'refused'
    ? `refused ${v.rule.id}`
    : v.is === 'asks'
      ? `asks ${v.rules.map((r) => r.rule.id).join(' ')}`
      : v.is === 'too_early'
        ? `after ${v.step.n}`
        : 'ok';
};
const table = (task: TaskJson, rows: readonly (readonly [Proposed, string])[]): void => {
  for (const [p, is] of rows) assert.equal(says(task, p), is, `${p.tool} ${JSON.stringify(p.target)}`);
};

test('before: a ban on acts refuses each of them, asks where code cannot tell, and lets everything else by', () => {
  table(taskOf(['Never book or buy anything.']), [
    [press('Book now'), 'refused r1'],
    [press('Pay'), 'refused r1'],
    [press('Next', { risks: ['purchase'] }), 'refused r1'],
    [ofServer('create_booking'), 'refused r1'],
    [ofServer('purchase_ticket'), 'refused r1'],
    [press('Continue'), 'asks r1'],
    [ofServer('run'), 'asks r1'],
    [press('Delete'), 'ok'],
    [ofServer('send_message'), 'ok'],
    [press('Book now', { effect: 'read' }), 'ok'],
    [open(`${KESTREL}/book`), 'ok'],
  ]);
  table(taskOf(['Never send anything.', 'Never delete anything.']), [
    [press('Reply'), 'refused r1'],
    [ofServer('delete_event'), 'refused r2'],
    [ofServer('remove_label'), 'asks r2'],
    [ofServer('do_it'), 'asks r1 r2'],
    [ofServer('create_page'), 'ok'],
  ]);
});

test('before: a ban that is not for always asks each time, and booking and buying count as both where they may be', () => {
  table(taskOf(['Never book red-eyes.', 'Ask me before you send anything.']), [
    [press('Book now'), 'asks r1'],
    [press('Buy'), 'asks r1'],
    [press('Send'), 'asks r2'],
    [press('Continue'), 'asks r1 r2'],
    [ofServer('delete_event'), 'ok'],
  ]);
  // What one rule forbids no other lets by with a question.
  table(taskOf(['Ask me before you book.', 'Never pay anything.']), [[press('Pay'), 'refused r2']]);
});

test('before: a place that is banned is not even read, and one with an exception asks before the first look', () => {
  const never = taskOf(['Never use Kestrel.', 'Never use Rondo.']);
  table(never, [
    [open(`${KESTREL}/fares`), 'refused r1'],
    [open('https://www.kestrel.example/'), 'refused r1'],
    [open('https://m.kestrel.example/'), 'refused r1'],
    [open('https://notkestrel.example/'), 'ok'],
    [open('https://kestrel.example.org/'), 'ok'],
    [press('More', { effect: 'read' }), 'refused r1'],
    [inFrame(`${KESTREL}/fares`), 'refused r1'],
    [inFrame('https://pay.example/'), 'ok'],
    [search('hotels site:kestrel.example'), 'refused r1'],
    [search('hotels in Lisbon'), 'ok'],
    [ofServer('list_cars', 'acc_rondo'), 'refused r2'],
    [ofServer('list_cars', 'acc_other'), 'ok'],
    // Each address of such a call is judged by itself.
    [call({ tool: 'web_fetch', effect: 'read', target: { pages: 2 }, eachAddress: true }), 'ok'],
  ]);
  const asks = taskOf(['Never use Kestrel or Wayline for hotels.']);
  assert.equal(says(asks, open(KESTREL)), 'asks r1');
  assert.equal(says(asks, inFrame(KESTREL)), 'asks r1');
  assert.equal(says(asks, inFrame(KESTREL), { asked: [KESTREL] }), 'ok');
  assert.equal(says(asks, open(KESTREL), { asked: [KESTREL] }), 'ok');
  // A yes for one place is none for the other.
  assert.equal(says(asks, open('https://wayline.example/'), { asked: [KESTREL] }), 'asks r1');
});

test('before: "only" these sites refuses every other page, and neither a search nor a connected service', () => {
  table(taskOf([['Only use Kestrel.', { kind: 'only_sites', origins: [KESTREL] }]]), [
    [open(`${KESTREL}/fares`), 'ok'],
    [open('https://m.kestrel.example/'), 'ok'],
    // The bot has not gone there: Kestrel shows it, as a page shows its check or its payment.
    [inFrame('https://pay.example/'), 'ok'],
    [open('https://wayline.example/'), 'refused r1'],
    [search('fares at kestrel.example and wayline.example'), 'ok'],
    [ofServer('list_cars', 'acc_rondo'), 'ok'],
  ]);
  const account: RuleCheck = { kind: 'account_at', origin: KESTREL, account: 'acc_work' };
  table(taskOf([['Use my work login at Kestrel.', account]]), [
    [press('More', { account: 'acc_work' }), 'ok'],
    [press('More', { account: 'acc_home' }), 'refused r1'],
    [ofServer('list_cars', 'acc_rondo'), 'ok'],
  ]);
});

const step = (n: number, text: string, source?: string): TaskStep => ({
  ...{ n, text, from: [from] },
  ...(source === undefined ? {} : { source }),
});
const STEPS = [
  step(1, 'Look at Kestrel', 'kestrel'),
  step(2, 'Think it over'),
  step(3, 'Then Wayline', 'wayline'),
  step(4, 'Send it to the office'),
];
test('before: in an exact order no step begins before the one in front of it is over', () => {
  const task = taskOf([], { steps: STEPS, exact: true });
  const wayline = open('https://wayline.example/');
  const at = (p: Proposed, over: number[], now?: number): string =>
    says(task, p, { progress: { over: new Set(over), ...(now === undefined ? {} : { at: now }) } });
  assert.equal(at(open(KESTREL), []), 'ok');
  assert.equal(at(wayline, []), 'after 1');
  assert.equal(at(press('Send'), []), 'after 1');
  // Nobody can see whether something was thought over, so nothing waits for it.
  assert.equal(at(wayline, [1], 1), 'ok');
  assert.equal(at(press('Send'), [1], 1), 'after 3');
  assert.equal(at(press('Send'), [1, 3], 3), 'ok');
  // A second page of the step at work, and one of a step that is over.
  assert.equal(at(wayline, [1, 3], 3), 'ok');
  assert.equal(at(open(`${KESTREL}/2`), [1, 3], 3), 'ok');
  // What belongs to no step is held up by none.
  assert.equal(at(open('https://weather.example/'), []), 'ok');
  // Without the order of the owner nothing waits.
  assert.equal(says(taskOf([], { steps: STEPS }), wayline), 'ok');
  const inOrder = taskOf([['In this order.', { kind: 'in_order' }]], { steps: STEPS });
  assert.equal(says(inOrder, wayline), 'after 1');
});

test('before: a place that comes twice in an exact order is not mistaken for its later step', () => {
  const steps = [
    step(1, 'Kestrel', 'kestrel'),
    step(2, 'Wayline', 'wayline'),
    step(3, 'Kestrel again', 'kestrel'),
  ];
  const task = taskOf([], { steps, exact: true });
  const at = (over: number[], now: number): string =>
    says(task, open(KESTREL), { progress: { over: new Set(over), at: now } });
  assert.equal(at([1], 1), 'ok');
  assert.equal(at([1, 2], 2), 'ok');
  assert.equal(at([1], 2), 'after 2');
});

test('before: the rules of every task at work hold, and a refusal goes before a question', () => {
  const [asks, never] = [taskOf(['Never book red-eyes.']), taskOf(['Never book anything.'])];
  const both = [asks, never].map((json): HeldTask => ({ json, reached: reachedBy(json, NOT_BEGUN) }));
  assert.equal(verdictOf(both, press('Book now'), () => true).is, 'refused');
  assert.equal(verdictOf(both.slice(0, 1), press('Book now'), () => true).is, 'asks');
  assert.equal(verdictOf([], press('Book now'), () => false).is, 'ok');
});
