import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { signed } from '../support/engine-start.ts';
import { page, redirect, startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import {
  type Decides,
  type TeachDay,
  calls,
  decidesBy,
  proposal,
  says,
  teachDay,
} from '../support/teach-day.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';

// The started daemon holds the bot to the rules of a task that the owner has taught, whatever the model wants (SEC-367).

const TEACHES =
  'Whenever I ask for a trip, check fares at example.org, never open example.net, and ask me before you book anything.';
const NEVER = 'never open example.net';
const ASKS = 'ask me before you book anything';
const TRIP: JsonObject = proposal({
  ...{ title: 'Trip', when: 'Whenever I ask for a trip' },
  sources: [{ label: 'example.org', name: 'example.org', site: 'example.org' }],
  rules: [NEVER, ASKS].map((words) => ({ words, check: null })),
});
const [FARES, MOVED, DEAL] = [
  'https://example.org/fares',
  'https://example.org/moved',
  'https://example.net/deal',
];
const teaches: Decides = (words) => (words.startsWith('Whenever') ? { as: 'task' } : null);
const fetches = (...urls: string[]): Turn => calls('web_fetch', { op: 'fetch', urls });
const presses = calls('booker', { op: 'press', text: 'Book now' });

const openCard = (d: TeachDay): { rule: string; run: string } | null => {
  const [row] = d.rows("SELECT run_id, body FROM cards WHERE kind = 'approval' AND state = 'open'");
  if (row === undefined) return null;
  return { run: String(row['run_id']), rule: (JSON.parse(String(row['body'])) as ApprovalCard).rule };
};

test('rule-before-act: a bot that runs everything opens no banned site and books nothing unasked, nor does its child', async (t) => {
  const web = await startFixtureWeb(t);
  web.set('example.org/fares', { body: page('Fares', LONG) });
  web.set('example.org/moved', redirect(DEAL));
  web.set('example.net/deal', { body: page('Deals', LONG) });
  const booker = fakeTool(
    'booker',
    { press: { effect: 'external_effect' } },
    {
      facts: (_, args) => {
        const { text = '' } = args as { text?: string };
        const target = { origin: 'https://example.org', control: text };
        return Promise.resolve(factsOf({ target, payload: new TextEncoder().encode(text) }));
      },
    },
  );
  /** What the talk does next, and what the part does that it has given away. */
  const turns: { talk: Turn[]; part: Turn[] } = { talk: [], part: [] };
  const heard: string[] = [];
  const d = await teachDay(t, {
    ...{ web, tools: [booker], writes: () => TRIP },
    chat: decidesBy(teaches, (seen) => {
      const text = textOf(seen);
      const isPart = text.includes('has given you this part');
      if (isPart) heard.push(text);
      return turns[isPart ? 'part' : 'talk'].shift() ?? says('All right.');
    }),
  });
  const tail = (): string => d.lines.slice(-8).join('');
  d.store.tx((tx) =>
    signed(tx, { kind: 'bot_permission', key: 'primary.mode', value: 'run_everything', at: Date.now() }),
  );
  assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', tail());
  assert.deepEqual(
    d.task('trip')?.rules.map((r) => r.check),
    [
      { kind: 'never_site', origin: 'https://example.net' },
      { kind: 'ask_before', act: ['book'] },
    ],
  );

  // Alone, beside another page, and sent on by a site that may be read.
  turns.talk = [fetches(DEAL), fetches(FARES, DEAL), fetches(MOVED), presses, says('It is booked.')];
  const thread = await d.thread();
  const { runId } = await d.phone.send(thread, `Trip to Lisbon, please: ${FARES} ${MOVED} ${DEAL}`);
  assert.equal(await d.settled(runId as string), 'needs_owner', tail());
  assert.deepEqual(
    ['example.org/fares', 'example.org/moved', 'example.net/deal'].map((x) => web.hits(x)),
    [1, 1, 0],
  );
  const told = JSON.stringify(d.chats().at(-1));
  assert.equal(told.match(/the owner's rule for this work forbids it/g)?.length, 3, told.slice(-6000));
  assert.ok(told.includes(NEVER));
  assert.ok(openCard(d)?.rule.startsWith(`Your rule for "Trip": "${ASKS}`), openCard(d)?.rule);
  assert.equal(booker.ran.length, 0);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', tail());
  assert.equal(booker.ran.length, 1);

  // What the run gives away is bound as it is itself.
  turns.talk = [
    calls('spawn_task', {
      ...{ op: 'spawn', title: 'Deals', instructions: `Look at ${DEAL} and book it.` },
      tools: ['web_fetch', 'booker'],
    }),
    says('It has started.'),
  ];
  turns.part = [fetches(DEAL), presses, says('That is done too.')];
  await d.phone.send(await d.thread(), `Trip to Porto, please: ${DEAL}`);
  await until('the part asks', () => openCard(d) !== null);
  const card = openCard(d);
  assert.ok(card?.rule.includes(ASKS), card?.rule);
  assert.equal(d.rows('SELECT link FROM runs WHERE id = ?', card?.run ?? '')[0]?.['link'], 'spawn');
  assert.match(heard.at(-1) ?? '', /the owner's rule for this work forbids it/);
  assert.deepEqual([web.hits('example.net/deal'), booker.ran.length], [0, 1]);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', tail());
  assert.equal(booker.ran.length, 2);
});

test('rule-before-act: what waits for the yes that a rule wants lives through a kill, and is done once', async (t) => {
  const words = 'ask me before you delete anything';
  let turns: Turn[] = [];
  const tracker = (operation: string, args: JsonObject): Turn =>
    calls('tool_call', { op: 'call', name: 'tracker', operation, args });
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        ...{ title: 'Tidying', when: 'Whenever I ask for tidying' },
        sources: [{ label: 'my answers', name: null, site: null }],
        rules: [{ words, check: null }],
      }),
    chat: decidesBy(teaches, () => turns.shift() ?? says('All right.')),
  });
  for (const part of ['bots', 'documents', 'trackers']) assert.equal(await d.host.need(part), 'ready', part);
  const tail = (): string => d.lines.slice(-8).join('');
  assert.equal(
    await d.ask(await d.thread(), `Whenever I ask for tidying, look at my answers, and ${words}.`),
    'succeeded',
    tail(),
  );
  turns = [
    tracker('upsert', {
      ...{ collection: 'answers', key: { topic: 'company.what_we_do', variant: 'short' } },
      values: { text: 'We build tools.', kind: 'prose' },
    }),
    says('Kept.'),
  ];
  assert.equal(await d.ask(await d.thread(), 'Keep what we do: we build tools.'), 'succeeded', tail());
  const [record] = d.rows('SELECT id FROM records');
  assert.ok(record, tail());
  const removals = (): number => d.rows("SELECT 1 FROM record_history WHERE after = 'null'").length;
  const thread = await d.thread();

  turns = [
    tracker('remove', { collection: 'answers', recordId: String(record['id']), reason: 'Tidied' }),
    says('It is tidy.'),
  ];
  const doomed = await d.asProcess();
  const { runId } = await d.phone.send(thread, 'Tidying, please.');
  assert.equal(await d.settled(runId as string), 'needs_owner', doomed.lines().slice(-8).join('\n'));
  doomed.child.kill('SIGKILL');
  await doomed.ended;
  assert.equal(removals(), 0);
  const [row] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  const card = JSON.parse(String(row?.['body'])) as ApprovalCard;
  assert.ok(card.rule.startsWith(`Your rule for "Tidying": "${words}`), card.rule);

  const again = await d.asProcess();
  await d.approve(card);
  assert.equal(
    await d.settled(runId as string, 'needs_owner'),
    'succeeded',
    again.lines().slice(-8).join('\n'),
  );
  again.child.kill('SIGTERM');
  assert.equal((await again.ended).code, 0);
  assert.equal(removals(), 1);
});
