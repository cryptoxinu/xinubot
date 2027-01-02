import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filesWith } from '../../support/computer-lab.ts';
import { playedComputer } from '../../support/computer-line.ts';
import { until } from '../../support/scripted-client.ts';
import { type Showing, showing } from '../../support/show-day.ts';
import { teachDay } from '../../support/teach-day.ts';

// "Show me" through the whole daemon: a signed take, the real socket, the one recorder, and a card (L89g).

const SITE = 'https://farefinch.example';
const NAME = 'search-farefinch-example';
/** An example and a secret, so that each can be looked for everywhere. */
const [PLACE, PASSWORD] = ['Quillmouth', 'canary-of-a-password-77c1'];
const questions = "SELECT id FROM cards WHERE kind = 'question'";

test('record-flag-signed: a take without the signed flag records nothing, and nothing is asked', async (t) => {
  const played = playedComputer();
  const d = await teachDay(t, { swap: played.swap });
  await d.thread();
  const owner = await showing(t, d, played, { origin: SITE, record: false });
  assert.equal(owner.line.last('control')?.recording, undefined);
  await owner.fills('Where to', PLACE);
  await owner.presses('Search');
  owner.stops();
  owner.line.say({ kind: 'hand_back' });
  await owner.line.holds('none');
  assert.deepEqual(d.rows(questions), []);
  assert.equal(d.task(NAME), null);
});

test('shown-task: what the owner shows is a task only after their yes, and one tap takes it back', async (t) => {
  const played = playedComputer();
  const d = await teachDay(t, { swap: played.swap });
  assert.equal(await d.host.need('tasks'), 'ready');
  const thread = await d.thread();
  const asked = d.script.seen.length;
  const owner = await showing(t, d, played, { origin: SITE });
  assert.equal(owner.line.last('control')?.recording, true);
  await owner.fills('Password', PASSWORD, { secret: true });
  await owner.fills('Where to', PLACE);
  await owner.fills('From day', '2027-04-02');
  await owner.fills('To day', '2027-04-05');
  await owner.presses('Search');
  await owner.fills('Card number', PASSWORD, { origin: 'https://frame.example' });
  owner.stops();
  await until(() => d.question(thread) !== null, `the question ${d.lines.slice(-8).join('')}`);
  const card = d.question(thread) ?? assert.fail();
  assert.match(card.prompt, /each time i ask you for a place and dates and search farefinch\.example/i);
  assert.equal(d.task(NAME), null, 'nothing is kept before the yes');

  await d.phone.change('POST', `/cards/${card.id}/answer`, { answer: { option: 'Save it' } });
  const task = d.task(NAME) ?? assert.fail(d.said(thread).text);
  assert.deepEqual(
    task.inputs.map((i) => i.name),
    ['place', 'dates'],
  );
  const path = `bots/primary/skills/${NAME}/sites/farefinch.example.json`;
  const steps = JSON.parse(d.file(path) ?? '{}') as { shown?: boolean; provedAt?: string };
  assert.deepEqual([steps.shown, steps.provedAt], [true, '']);
  const { text, receipts } = d.said(thread);
  assert.match(text, /Learnt as \*\*Search farefinch\.example\*\*/);
  const [receipt] = receipts;
  assert.equal(receipt?.change, 'learnt');
  assert.ok(receipt.lines?.some((l) => l.text.includes('I never keep that')));
  const [change] = d.rows('SELECT actor, origin, verb FROM home_changes ORDER BY n DESC LIMIT 1');
  assert.equal(change?.['actor'], `owner:${d.phone.id}`);
  assert.deepEqual([change['origin'], change['verb']], ['owner', 'create']);

  // never-recorded: neither in a file nor in the log, and no model was asked anything.
  for (const canary of [PLACE, PASSWORD, '2027-04-02']) {
    assert.deepEqual(filesWith(d.root, canary), [], canary);
    assert.ok(!d.lines.some((l) => l.includes(canary)), canary);
  }
  assert.equal(d.script.seen.length, asked);

  await d.ask(thread, 'Undo that.');
  assert.equal(d.task(NAME), null);
  assert.equal(d.file(path), null, 'the way goes with its task');
});

test('recording-goes: a no keeps nothing, and a second answer cannot bring it back', async (t) => {
  const played = playedComputer();
  const d = await teachDay(t, { swap: played.swap });
  const thread = await d.thread();
  const owner = await showing(t, d, played, { origin: SITE });
  await owner.fills('Where to', PLACE);
  await owner.presses('Search');
  owner.line.say({ kind: 'hand_back' });
  await until(() => d.question(thread) !== null, `the question ${d.lines.slice(-8).join('')}`);
  const { id } = d.question(thread) ?? assert.fail();
  await d.phone.change('POST', `/cards/${id}/answer`, { answer: { option: 'Don’t save' } });
  assert.equal(d.said(thread).text, 'All right, I have kept nothing of it.');
  assert.equal(d.task(NAME), null);
  await assert.rejects(d.phone.change('POST', `/cards/${id}/answer`, { answer: { option: 'Save it' } }));
  assert.equal(d.task(NAME), null);

  // Whoever typed nothing has shown nothing.
  const next = await showing(t, d, played, { origin: SITE, takeId: 'take-2' });
  await next.presses('Offers');
  next.stops();
  await until(
    () => d.said(thread).text.startsWith('I saw nothing'),
    `the answer ${d.lines.slice(-8).join('')}`,
  );
  assert.equal(d.question(thread), null);
});

test('shown-task: a yes to a card saves what stood there, and when that has changed there is a new card first', async (t) => {
  const played = playedComputer();
  const d = await teachDay(t, { swap: played.swap });
  const thread = await d.thread();
  const shows = async (takeId: string, ...fills: Parameters<Showing['fills']>[]) => {
    const before = d.question(thread)?.id;
    const owner = await showing(t, d, played, { origin: SITE, takeId });
    for (const fill of fills) await owner.fills(...fill);
    await owner.presses('Search');
    owner.line.say({ kind: 'hand_back' });
    const isNew = (): boolean => ![undefined, before].includes(d.question(thread)?.id);
    await until(isNew, `the question ${d.lines.slice(-8).join('')}`);
    return d.question(thread) ?? assert.fail();
  };
  const saves = (id: string) =>
    d.phone.change('POST', `/cards/${id}/answer`, { answer: { option: 'Save it' } });
  const changes = (): number => d.rows('SELECT n FROM home_changes').length;
  /** The card that took the place of this one. */
  const nextAfter = async (id: string) => {
    await until(() => ![undefined, id].includes(d.question(thread)?.id), 'the new card');
    return d.question(thread) ?? assert.fail();
  };

  // The owner gets an account at the place between the card and their yes.
  const first = await shows('take-1', ['Password', PASSWORD, { secret: true }], ['Where to', PLACE]);
  assert.doesNotMatch(first.prompt, /with your account/);
  const account = 'acc_01JZ0000000000000000000001';
  d.store.tx((tx) =>
    tx
      .prepare(
        "INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, origin_url, created_at) VALUES (?, 'personal', 'site', 'Farefinch', 'ok', 0, 1, 1, 1, ?, ?, 1)",
      )
      .run([account, JSON.stringify({ namedTo: ['primary'] }), SITE]),
  );
  const before = changes();
  await saves(first.id);
  assert.deepEqual([d.task(NAME), changes()], [null, before], 'it was not on the card');
  const second = await nextAfter(first.id);
  assert.match(second.prompt, /with your account/);

  // A task that the owner has saved meanwhile is not changed by a yes to a card that spoke of a new one.
  const other = await shows('take-2', ['Password', PASSWORD, { secret: true }], ['Where to', PLACE]);
  await saves(other.id);
  assert.equal(d.task(NAME)?.sources[0]?.account, account);
  const after = changes();
  await saves(second.id);
  assert.equal(changes(), after, 'the card had said nothing of the task that is there now');
  assert.match(
    (await nextAfter(second.id)).prompt,
    /^I do that already, as \*\*Search farefinch\.example\*\*/,
  );
});
