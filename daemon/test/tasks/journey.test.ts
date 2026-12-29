import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ApprovalCard, JsonObject, TaskChangeAnswer, TaskList, TaskNote } from '@xinu/proto';
import { fakeTool, factsOf } from '../support/tool-start.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import { filesIn, finds } from '../support/spellings.ts';
import { type TeachDay, calls, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';

const TEACHES =
  'Whenever I ask you to log into point.me, check award fares; also the rental costs at Hertz with the company code; gather all rates and compare them; also check Google Flights.';
const TRIP: JsonObject = proposal({
  ...{ title: 'Trip search', when: 'Whenever I ask you to log into point.me' },
  inputs: [
    { name: 'place', type: 'place', required: true, choices: [], assume: null },
    { name: 'dates', type: 'days', required: true, choices: [], assume: null },
  ],
  sources: [
    { label: 'award fares', name: 'point.me', site: 'point.me' },
    { label: 'the rental costs at Hertz', name: 'Hertz', site: null },
    { label: 'Google Flights', name: null, site: null },
  ],
  steps: [{ words: 'gather all rates and compare them', source: null }],
  result: { form: 'comparison', fields: [] },
});
const day = (t: TestContext, o: Parameters<typeof teachDay>[1] = {}): Promise<TeachDay> =>
  teachDay(t, { writes: () => TRIP, ...o });
const labels = (d: TeachDay, name = 'trip-search'): string[] =>
  d.task(name)?.sources.map((s) => s.label) ?? [];
const tell = async (d: TeachDay, thread: string, words: string): Promise<ReturnType<TeachDay['said']>> => {
  assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-8).join(''));
  return d.said(thread);
};
const noFault = (d: TeachDay): void =>
  assert.deepEqual(
    d.lines.filter((l) => l.includes('"level":"error"') && !l.includes('claude-plan')),
    [],
  );

test("tasks.journey: the owner's own example is taught, used with an approval, corrected and forgotten by talking", async (t) => {
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    {
      facts: () =>
        Promise.resolve(
          factsOf({ target: { to: 'the board' }, payload: new TextEncoder().encode('Lisbon, 640 euros') }),
        ),
    },
  );
  const asked: string[] = [];
  const d = await day(t, {
    tools: [post],
    // What code is not sure of is decided by the model that answers, from the note beside the message.
    chat: decidesBy(
      (words) => {
        const as = { 'Not Hertz any more.': 'task_rule', 'Forget the trip search.': 'remove_task' }[words];
        return as === undefined ? null : { as, task: 'trip-search' };
      },
      (seen) => {
        const all = seen.blocks.map((b) => b.text ?? '').join('\n');
        asked.push(all);
        return all.includes('Lisbon, 640') || !all.includes('Lisbon') || asked.length > 1
          ? says('Kestrel is the best.')
          : calls('post', { op: 'send', text: 'x' });
      },
    ),
  });
  const thread = await d.thread();

  // Taught: no command, no form, no question and no request of the chat.
  const learnt = await tell(d, thread, TEACHES);
  assert.equal(
    learnt.text,
    'Learnt as **Trip search**: award fares and the rental costs at Hertz and Google Flights, then one pick. Give me a place and dates.',
  );
  assert.deepEqual(
    learnt.receipts.map((r) => [r.change, r.title]),
    [['learnt', 'Trip search']],
  );
  // The writer has left out "with the company code", and was asked for it once more.
  assert.deepEqual([d.chats().length, d.writers().length, d.question(thread)], [0, 2, null]);
  assert.equal(d.task('trip-search')?.sources[0]?.origin, 'https://point.me');
  assert.match(
    d.file('bots/primary/skills/trip-search/SKILL.md') ?? '',
    /with the company code/,
    'what the writer left out is kept',
  );

  // Asked for by its name: code gives the bot the task and what was said for it.
  assert.equal(await d.ask(thread, 'Trip search to Lisbon, 12 to 19 March.'), 'needs_owner');
  assert.match(
    asked[0] ?? '',
    /A task that the owner taught you: "Trip search" \(trip-search\)[^]*place: Lisbon \(from: message\)\ndates: 12 to 19 March/,
  );
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  assert.equal((JSON.parse(String(card?.['body'])) as ApprovalCard).payload, 'Lisbon, 640 euros');
  assert.equal(post.ran.length, 0);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(post.ran.length, 1);
  assert.equal(d.said(thread).text, 'Kestrel is the best.');

  // Corrected, in the words of a person. "It" is the task that ran.
  const used = d.chats().length;
  const gone = await tell(d, thread, 'Not Hertz any more.');
  assert.equal(gone.text, 'Done. No Hertz from now on.');
  assert.deepEqual(labels(d), ['award fares', 'Google Flights']);
  await tell(d, thread, 'Undo that.');
  assert.deepEqual(labels(d), ['award fares', 'the rental costs at Hertz', 'Google Flights']);
  await tell(d, thread, 'Not Hertz any more.');

  // Looked at.
  const list = (await d.phone.call('GET', '/tasks/primary')) as unknown as TaskList;
  // The history tells of it too: what came, whose idea it was, and which of the tasks it is.
  assert.deepEqual(
    list.learnt?.slice(-1).map(({ title, what, way, task }) => [title, what, way, task]),
    [['Trip search', 'new', 'told', list.tasks[0]?.name]],
  );
  assert.deepEqual(
    list.tasks.map((x) => [x.title, x.madeBy, x.when, x.line, typeof x.lastUsedAt]),
    [
      [
        ...['Trip search', 'owner', 'Whenever you ask me to log into point.me'],
        ...['Award fares and Google Flights, then one pick.', 'number'],
      ],
    ],
  );

  // Forgotten, and back with one word.
  assert.equal(
    (await tell(d, thread, 'Forget the trip search.')).text,
    'Done. I have forgotten **Trip search**.',
  );
  assert.equal(d.task('trip-search'), null);
  await tell(d, thread, 'Undo that.');
  assert.deepEqual(labels(d), ['award fares', 'Google Flights']);
  // Three sentences were for the model: each took the turn that it runs anyway, and "Undo that." took none.
  assert.equal(d.chats().length - used, 3 * 2);
  assert.equal(d.writers().length, 2);
  noFault(d);
});

test('tasks.named: a message that names a task brings what was taught of it, and no word that it is asked for', async (t) => {
  const requests: string[] = [];
  const d = await day(t, {
    chat: decidesBy(
      () => null,
      (seen) => {
        requests.push(seen.blocks.map((b) => b.text ?? '').join('\n'));
        return says('Fine.');
      },
    ),
  });
  await tell(d, await d.thread(), TEACHES);
  for (const words of [
    "Don't run Trip search today.",
    'What is Trip search?',
    'Trip search to Lisbon, 12 to 19 March.',
  ]) {
    const n = requests.length;
    await tell(d, await d.thread(), words);
    const asked = requests[n] ?? '';
    assert.match(asked, /A task that the owner taught you: "Trip search" \(trip-search\)/, words);
    assert.match(
      asked,
      /When it only speaks of it, or says that it is not wanted now, [^\n]*do not run it/,
      words,
    );
    assert.doesNotMatch(asked, /The owner asks for/, words);
    if (!words.includes('Lisbon'))
      assert.match(asked, /Still missing: [^\n]+\. When you do the task, /, words);
  }
});

test('tasks.routes: the phone reads the list and the note, takes a line out, takes back, brings back and removes', async (t) => {
  const d = await day(t);
  const thread = await d.thread();
  await tell(d, thread, TEACHES);
  const id = d.task('trip-search')?.id ?? '';
  const note = async (): Promise<TaskNote> =>
    (await d.phone.call('GET', `/tasks/primary/${id}`)) as unknown as TaskNote;
  const change = async (
    method: 'POST' | 'DELETE',
    path: string,
    body: JsonObject = {},
  ): Promise<TaskChangeAnswer> =>
    (await d.phone.change(method, `/tasks/primary/${path}`, body)) as unknown as TaskChangeAnswer;

  const first = await note();
  assert.deepEqual(
    first.lines.map((l) => l.part),
    ['where', 'where', 'where', 'step', 'step', 'asks', 'asks'],
  );
  const hertz = first.lines.find((l) => l.text.includes('Hertz'));
  const less = await change('DELETE', `${id}/lines/${encodeURIComponent(hertz?.id ?? '')}`);
  assert.deepEqual(labels(d), ['award fares', 'Google Flights']);
  const second = await note();
  assert.deepEqual([second.version, second.earlier.map((e) => e.version)], [less.version, [first.version]]);

  await change('POST', `${id}/undo`, { version: less.version });
  assert.equal(labels(d).length, 3);
  // The note says what each version changed, and marks the line that came in later.
  const third = await note();
  assert.deepEqual(
    third.earlier.map((e) => [e.what, e.by]),
    [
      ['The rental costs at Hertz removed', 'owner'],
      ['As you first said it', 'owner'],
    ],
  );
  assert.deepEqual(
    third.lines.filter((l) => l.addedAt !== undefined).map((l) => l.text),
    ['The rental costs at Hertz'],
  );
  assert.deepEqual([third.used, third.lastUsedAt, first.earlier], [0, undefined, []]);
  await change('POST', `${id}/bring-back`, { version: less.version });
  assert.equal(labels(d).length, 2);

  const out = await change('DELETE', id);
  assert.equal(out.gone, true);
  await assert.rejects(note(), { code: 'not_found' });
  await change('POST', `${id}/undo`, { version: out.version });
  assert.equal(labels(d).length, 2);

  await assert.rejects(d.phone.call('GET', '/tasks/nobody'), { code: 'not_found' });
  await assert.rejects(change('DELETE', `${id}/lines/where:nothing`), { code: 'not_found' });
  await assert.rejects(change('POST', 'no-such/undo', { version: out.version }), { code: 'not_found' });
  noFault(d);
});

test('tasks.which: what is taken away goes where it lives, and the bot asks when more than one is meant', async (t) => {
  const made: Record<string, JsonObject> = {
    flight: proposal({
      title: 'Flight prices',
      when: 'Whenever I ask for flight prices',
      sources: [{ label: 'Kestrel', name: null, site: null }],
    }),
    hotel: proposal({
      title: 'Hotel prices',
      when: 'Whenever I ask for hotel prices',
      sources: [{ label: 'Innfinder', name: null, site: null }],
    }),
  };
  const d = await day(t, {
    writes: (said) => (said.includes('hotel') ? made['hotel'] : made['flight']),
    // The model says what is meant, and where it names no task it is for the bot to ask.
    chat: decidesBy((words) => {
      if (words.startsWith('Whenever')) return { as: 'task' };
      if (words.startsWith('Rename')) return { as: 'rename_task', task: 'flight-prices' };
      return { as: words.includes('rule') ? 'remove_rule' : 'remove_task' };
    }),
  });
  const thread = await d.thread();
  await tell(d, thread, 'Whenever I ask for flight prices, check Kestrel.');
  await tell(d, thread, 'Whenever I ask for hotel prices, check Innfinder.');
  await tell(d, thread, 'Always answer me in short sentences.');
  const rules = (): string => d.file('bots/primary/corrections.md') ?? '';
  assert.match(rules(), /Always answer me in short sentences/);

  // Two tasks are about prices: a card asks, and nothing goes before the answer.
  await tell(d, thread, 'Forget the task about prices.');
  const ask = d.question(thread);
  assert.deepEqual(
    [ask?.prompt, ask?.options],
    ['Which one should I forget?', ['Flight prices', 'Hotel prices', 'Leave it as it is']],
  );
  assert.ok(d.task('flight-prices') !== null && d.task('hotel-prices') !== null);
  await d.phone.answer(ask?.id ?? '', { option: 'Hotel prices' });
  await until('it is forgotten', () => d.task('hotel-prices') === null);
  assert.ok(d.task('flight-prices') !== null);
  assert.equal(d.said(thread).text, 'Done. I have forgotten **Hotel prices**.');

  // A rule goes from where the rules live, and no task is touched.
  const done = await tell(d, thread, 'Forget the rule about short sentences.');
  assert.match(done.text, /^Done\. This holds no more: "Always answer you in short sentences"/);
  assert.doesNotMatch(rules(), /short sentences/);
  assert.ok(d.task('flight-prices') !== null);

  // Another name goes to the task.
  assert.equal(
    (await tell(d, thread, 'Rename flight prices to Air fares.')).text,
    'Done. It is **Air fares** now.',
  );
  assert.equal(d.task('flight-prices')?.title, 'Air fares');
  noFault(d);
});

test('tasks.secret: one sentence gives the vault its value and the task a reference, and the value stands nowhere else', async (t) => {
  const SECRET = 'KX-8821447';
  const d = await day(t, {
    writes: () =>
      proposal({
        ...{ title: 'Rental car', when: 'Whenever I ask for a rental car' },
        sources: [{ label: 'Hertz', name: null, site: null }],
      }),
    chat: decidesBy(() => ({ as: 'task' })),
  });
  const thread = await d.thread();
  const reply = await tell(
    d,
    thread,
    `Whenever I ask for a rental car, check Hertz, and when you book there, use the company code ${SECRET}.`,
  );
  assert.match(reply.text, /^Learnt as \*\*Rental car\*\*: Hertz with your codes/);
  const [item] = d.rows('SELECT id, kind FROM vault_items');
  assert.equal(item?.['kind'], 'membership');
  assert.deepEqual(d.task('rental-car')?.sources[0]?.items, [item?.['id']]);
  noFault(d);

  // In no file, row, log line, answer or request to a model, in whatever spelling.
  const shown = [
    d.phone.applied(),
    await d.phone.call('GET', `/tasks/primary/${d.task('rental-car')?.id ?? ''}`),
  ];
  await d.stop();
  const all = new Map<string, Buffer | string>([
    ...filesIn(d.root),
    ['the log', d.lines.join('')],
    ['the phone', JSON.stringify(shown)],
    ['the models', JSON.stringify(d.script.seen)],
  ]);
  assert.deepEqual(finds(SECRET, all), []);
});

test('tasks.kill: a teaching that a kill cut off is taught once after the next start', async (t) => {
  let hangs = true;
  const d = await day(t, {
    writes: () =>
      hangs ? { events: [{ stall_ms: 1000 }, { text: JSON.stringify(TRIP) }, { stop: 'end' }] } : TRIP,
    // It stands still, so what waits for it is never answered.
    modelClock: new FakeClock(),
  });
  const thread = await d.thread();
  const first = await d.asProcess();
  const { runId } = await d.phone.send(thread, TEACHES);
  await until('the writer is asked', () => d.writers().length === 1);
  first.child.kill('SIGKILL');
  assert.equal((await first.ended).signal, 'SIGKILL');
  assert.deepEqual(d.rows('SELECT * FROM taught'), []);

  hangs = false;
  const second = await d.asProcess();
  assert.equal(await d.settled(runId as string), 'succeeded');
  second.child.kill('SIGTERM');
  assert.equal((await second.ended).code, 0);
  assert.equal(d.rows("SELECT 1 FROM taught WHERE state = 'done'").length, 1);
  assert.equal(d.rows("SELECT 1 FROM events WHERE type = 'task.saved'").length, 1, 'once');
  assert.equal(d.said(thread).receipts[0]?.title, 'Trip search');
});
