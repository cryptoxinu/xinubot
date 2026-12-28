import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HomeView } from '../../src/bots/home-repo.ts';
import { changeOf } from '../../src/tasks/teach/change.ts';
import { type Codes, NO_CODES } from '../../src/tasks/teach/codes.ts';
import { learntLine } from '../../src/tasks/teach/receipt.ts';
import { confirmed, ownRule, voiced } from '../../src/tasks/teach/voice.ts';
import type { TaskJson } from '../../src/tasks/schema/types.ts';
import { filesOf } from '../../src/tasks/teach/files.ts';
import { lossOf } from '../../src/tasks/teach/loss.ts';
import { NO_PLACES, TRAVEL, TRAVEL_WRITTEN, made, typed } from './words.ts';

const codesAt = (...has: string[]): Codes => ({ has: new Set(has), wanted: [] });

test('receipt-by-code: the receipt of the drawn example is made from the task', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  assert.equal(
    learntLine(task, codesAt(...task.sources.slice(2).map((s) => s.id))),
    'Learnt as **Trip search**: award seats at Larkwing, fares on Farefinch, cars at Rondo, Kestrel and Wayline with your codes, then one pick. Give me a place and dates.',
  );
});

test('the receipt keeps the capitals of names, the places that have a code, and an order of the owner', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  const [first] = task.sources;
  assert.ok(first);
  const at = (labels: readonly string[], more: Partial<TaskJson> = {}, codes = NO_CODES): string =>
    learntLine(
      {
        ...{ ...task, inputs: [], steps: [], rules: [], ...more },
        sources: labels.map((label, n) => ({ ...first, id: `s${n}`, label })),
      },
      codes,
    ).replace(/^Learnt as \*\*Trip search\*\*: |, then one pick\.$/gu, '');
  const cars = ['Cars at Rondo', 'Kestrel'];
  assert.equal(
    at(['Award seats at Larkwing', ...cars]),
    'award seats at Larkwing and cars at Rondo and Kestrel',
  );
  assert.equal(at(['Google Flights', 'Seat Guru on Farefinch']), 'Google Flights and Seat Guru on Farefinch');
  // Place by place: one that has none is never said to have one.
  assert.equal(at(cars, {}, codesAt('s0', 's1')), 'cars at Rondo and Kestrel with your codes');
  assert.equal(at(cars, {}, codesAt('s1')), 'cars at Rondo and Kestrel (with your code at Kestrel)');
  assert.equal(
    at([...cars, 'Wayline'], {}, codesAt('s0', 's2')),
    'cars at Rondo, Kestrel and Wayline (with your codes at Rondo and Wayline)',
  );
  const fares = [...cars, 'Fares on Farefinch'];
  assert.equal(at(fares), 'fares on Farefinch and cars at Rondo and Kestrel');
  assert.equal(at(fares, { exact: true }), 'cars at Rondo and Kestrel and fares on Farefinch');
});

test('a rule in the note is what the bot does, and one that orders nothing stays as it was said', () => {
  for (const [said, line] of [
    ['Always skip basic economy.', 'I skip basic economy.'],
    ['skip basic economy', 'I skip basic economy'],
    ['Never book anything.', 'I never book anything.'],
    ['Don’t show red-eyes', "I don't show red-eyes"],
    ['Only show direct flights', 'I only show direct flights'],
    ['always show my total price', 'I show your total price'],
    ['Never more than 10 hours', 'Never more than 10 hours'],
    ['Always be brief', 'Always be brief'],
    ['Price under 900', 'Price under 900'],
    ['window seats only', 'window seats only'],
  ] as const)
    assert.equal(ownRule(said), line);
});

test('a task that looks nowhere says its first step', () => {
  const said = [
    typed('When I say "morning round", open my calendar, read the unread mails and tell me what matters.'),
  ];
  assert.equal(
    learntLine(made(said).task, NO_CODES),
    'Learnt as **Morning round**: open your calendar and 2 more steps.',
  );
});

test('a change is confirmed in the voice of the bot', () => {
  for (const [said, line] of [
    ['Always skip basic economy.', 'No basic economy from now on.'],
    ['not Hertz any more', 'No Hertz from now on.'],
    ['Also check Google Flights.', 'Google Flights too from now on.'],
    ['no more red-eye flights please', 'No red-eye flights from now on.'],
    ['always show my total price', 'From now on: always show your total price.'],
  ] as const)
    assert.equal(confirmed(said), line);
});

test('only the person changes, and never a word inside an address', () => {
  assert.equal(voiced('Whenever I ask you to log into point.me'), 'Whenever you ask me to log into point.me');
  assert.equal(voiced('use my card at we.example/me'), 'use your card at we.example/me');
});

const after = (task: TaskJson, words: string): ReturnType<typeof changeOf> =>
  changeOf(task, [typed(words, 'msg_2')], { messageId: 'msg_2', start: 0, end: words.length }, NO_PLACES);
/** How much of what the owner had said goes with a change, as the one check of it counts. */
const lost = (was: TaskJson, is: TaskJson | undefined): string[] => {
  const files = new Map(filesOf('primary', was, 'personal').map((f) => [f.path, f.text]));
  const view = { read: (path: string) => files.get(path) ?? null } as unknown as HomeView;
  return lossOf(view, is === undefined ? [] : filesOf('primary', is, 'personal')).words;
};
const labels = (t: TaskJson | undefined): string[] => (t?.sources ?? []).map((s) => s.label);

test('a place goes, comes and takes the place of another by being said', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  const without = after(task, 'Not Rondo any more.');
  assert.deepEqual(labels(without?.task), [
    'award seats at Larkwing',
    'fares on Farefinch',
    'Kestrel',
    'Wayline',
  ]);
  assert.equal(lost(task, without?.task).length, 1);
  assert.ok(labels(after(task, 'Also check Google Flights.')?.task).includes('Google Flights'));
  const other = labels(after(task, 'Take Skylark instead of Wayline.')?.task);
  assert.ok(other.includes('Skylark') && !other.includes('Wayline'));
});

test('a rule is added once, the same limit said anew takes the place of the old one, and more room is a loosening', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  const first = after(task, 'Never above 900 euros.');
  assert.equal(first?.task.rules.length, 2);
  const less = after(first?.task ?? task, 'Never above 700 euros.');
  assert.deepEqual([less?.task.rules.length, lost(first?.task ?? task, less?.task)], [2, []]);
  const more = after(first?.task ?? task, 'Never above 1.200 euros.');
  assert.deepEqual([more?.task.rules.length, lost(first?.task ?? task, more?.task).length], [2, 1]);
  assert.deepEqual(more?.task.rules[1]?.check, {
    kind: 'limit',
    field: 'price',
    op: 'max',
    value: '1200 EUR',
  });
});

test('a rule goes by being said, and code asks when it is not clear which', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  const gone = after(task, 'Forget the rule about booking.');
  assert.deepEqual([gone?.task.rules.length, lost(task, gone?.task).length], [0, 1]);
  assert.equal(after(task, 'Drop the rule about luggage.'), null);
});

test('a place that is never to go stays, and the owner is taken at their word', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  for (const words of [
    'Never remove Kestrel.',
    "Don't drop Kestrel.",
    "Don't stop checking Kestrel.",
    'Never search without Kestrel, Rondo and Wayline.',
    "Don't ever take Kestrel out.",
    "You don't have to skip Kestrel any more.",
  ]) {
    const now = after(task, words)?.task;
    assert.deepEqual(labels(now), labels(task), words);
    assert.deepEqual(
      now?.rules.map((r) => r.words),
      ['Never book anything.', words],
    );
  }
  const both = after(task, 'Drop Rondo, but never remove Kestrel.')?.task;
  assert.deepEqual(labels(both), ['award seats at Larkwing', 'fares on Farefinch', 'Kestrel', 'Wayline']);
  assert.equal(both?.rules.length, 2);
  // A rule that is never to go does not go either.
  assert.equal(after(task, 'Never drop the rule about booking.')?.task.rules.length, 2);
});

test('the least and the most are two rules, and a rule whose place is taken is named', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  const most = after(task, 'Never above 900 euros.');
  assert.equal(most?.line, 'From now on: never above 900 euros.');
  const both = after(most.task, 'Never below 500 euros.');
  assert.deepEqual(
    both?.task.rules.slice(1).map((r) => r.check),
    [
      { kind: 'limit', field: 'price', op: 'max', value: '900 EUR' },
      { kind: 'limit', field: 'price', op: 'min', value: '500 EUR' },
    ],
  );
  assert.doesNotMatch(both?.line ?? '', /holds no more/);
  for (const [words, op] of [
    ['Never below 4 stars.', 'min'],
    ['Not less than 4 stars.', 'min'],
    ['No less than 4 stars.', 'min'],
    ["Don't go under 4 stars.", 'min'],
    ['Skip hotels under 4 stars.', 'min'],
    ['Never go over 4 stars.', 'max'],
    ['No breakfast, and under 4 stars.', 'max'],
    ['Show at least 5 results under 4 stars.', 'max'],
  ] as const)
    assert.deepEqual(
      after(task, words)?.task.rules[1]?.check,
      { kind: 'limit', field: 'rating', op, value: '4' },
      words,
    );
  const less = after(both?.task ?? task, 'Never above 700 euros.');
  assert.equal(less?.task.rules.length, 3);
  assert.match(less.line, /This holds no more: "Never above 900 euros"\.$/);
});

test('a limit at one place leaves the place in the task, and is a rule', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  for (const words of [
    'Never above 900 euros on Kestrel.',
    'Not under 4 stars at Kestrel.',
    'On Kestrel, nothing above 1,200 euros.',
  ]) {
    const now = after(task, words)?.task;
    assert.deepEqual(labels(now), labels(task), words);
    assert.deepEqual([now?.rules.at(-1)?.words, now?.rules.at(-1)?.check], [words, undefined]);
  }
  // What is to go beside it goes, and the limit is kept.
  const both = after(task, 'Drop Rondo, and never above 900 euros on Kestrel.')?.task;
  assert.deepEqual(labels(both), ['award seats at Larkwing', 'fares on Farefinch', 'Kestrel', 'Wayline']);
  assert.equal(both?.rules.length, 2);
});

test('a limit that no check holds is said anew with another number, and takes the place of the old one', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  const rules = (...said: string[]): string[] =>
    said.reduce((t, words) => after(t, words)?.task ?? t, task).rules.map((r) => r.words);
  const all = 'Never book anything.';
  for (const [old, now] of [
    ['At most 200 dollars per night.', 'At most 150 dollars per night.'],
    ['Never above 900 euros in July.', 'Never above 700 euros in July.'],
    ['Never book before 8 am.', 'Never book before 9 am.'],
  ] as const)
    assert.deepEqual(rules(old, now), [all, now]);
  for (const [one, other] of [
    ['At most 200 dollars per night.', 'At most 900 dollars per week.'],
    ['Never above 900 euros in July.', 'Never above 700 euros in May.'],
    ['Never book before 8 am.', 'Never book after 8 am.'],
    ['At most 200 dollars per night.', 'At most 900 dollars.'],
  ] as const)
    assert.deepEqual(rules(one, other), [all, one, other]);
});

test('a numbered place is dropped and added as any other, and a limit beside a new place is kept', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  const added = after(task, 'Also check Skylark, at most 900 euros.')?.task;
  assert.equal(labels(added).at(-1), 'Skylark');
  assert.deepEqual(
    [added?.rules.at(-1)?.words, added?.rules.at(-1)?.check],
    ['Also check Skylark, at most 900 euros.', undefined],
  );
  const motel = {
    ...task,
    sources: [...task.sources, { id: 'm', label: 'Motel 6', route: 'browser' as const }],
  };
  for (const words of ['No Motel 6.', 'Drop Motel 6.', 'Not Motel 6 any more.'])
    assert.deepEqual(labels(after(motel, words)?.task), labels(task), words);
});

test('a reading that the owner picks takes the place of the words that were not clear', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  const words = (t: TaskJson | undefined): (string | undefined)[] => (t?.rules ?? []).map((r) => r.words);
  const unclear = after(task, 'Hotels above 4 stars.')?.task ?? task;
  const picked = after(unclear, 'at least 4 stars');
  assert.deepEqual(words(picked?.task), ['Never book anything.', 'at least 4 stars']);
  assert.match(picked?.line ?? '', /This holds no more: "Hotels above 4 stars"\.$/);
  // Another number is no reading of it, and what says more than the limit stays.
  assert.equal(after(unclear, 'at least 3 stars')?.task.rules.length, 3);
  const more = after(task, 'No breakfast under 4 stars.')?.task ?? task;
  assert.equal(after(more, 'at least 4 stars')?.task.rules.length, 3);
});

test('what a rule says beside its limit is not lost when that limit is changed', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  const words = (t: TaskJson | undefined): (string | undefined)[] => (t?.rules ?? []).map((r) => r.words);
  const hours = 'Only flights under 10 hours for under $200.';
  for (const old of [hours, 'Never above 200 dollars, and no red-eyes.']) {
    const was = after(task, old)?.task ?? task;
    for (const now of ['Stay under $150.', 'Up to $300.']) {
      const is = after(was, now);
      assert.deepEqual(words(is?.task), ['Never book anything.', old, now]);
      assert.deepEqual(lost(was, is?.task), []);
      const says = now === 'Up to $300.' ? 'This is stricter and still stands' : 'This still holds beside it';
      assert.ok(is?.line.endsWith(` ${says}: "${old.slice(0, -1)}".`), is?.line);
    }
  }
  // Said anew with both of its limits, it takes the place of the old one. More hours are a loss, whatever the price.
  const was = after(task, hours)?.task ?? task;
  for (const [now, n] of [
    ['Only flights under 10 hours for under $150.', 0],
    ['Only flights under 12 hours for under $150.', 1],
  ] as const) {
    const is = after(was, now)?.task;
    assert.deepEqual([words(is), lost(was, is).length], [['Never book anything.', now], n]);
  }
});
