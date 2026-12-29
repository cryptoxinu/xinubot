import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { TaskJson } from '../../src/tasks/schema/types.ts';
import { asksCheckpoint, checkpoint, withShortLegs } from '../support/checkpoints.ts';
import { signed } from '../support/engine-start.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { putBot } from '../support/put-bot.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { type TeachDay, calls, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

// Whichever way work goes to another bot or run, all the owner's rules for it go along, or it does not go (R-376).

const RULES = ['never delete anything', 'never open example.net', 'show 3 options'];
const TEACHES = `Whenever I ask for a filing round, write all the parts, ${RULES.join(', ')}.`;
const ROUND = proposal({
  ...{ title: 'Filing round', when: 'Whenever I ask for a filing round' },
  steps: [{ words: 'write all the parts', source: null }],
  rules: RULES.map((words) => ({ words, check: null })),
});
const ORDER = 'Write the second drawer.';
const DEAL = 'example.net/deal';
const HANDS_ON = calls('task', { op: 'handoff', bot: 'ada', body: ORDER });
const page = (n: number): Turn =>
  calls('files_write', { op: 'write', path: `page-${n}.md`, content: 'A page.\n' });
const fails: Turn = { events: [{ error: { code: 'provider_error', status: 400 } }] };

interface Day {
  d: TeachDay;
  /** What the talk of the owner answers next, and what it was answered. */
  talk: Turn[];
  heard: string[];
  /** What the other bot answers next, and each of its requests but those for a checkpoint. */
  ada: Turn[];
  asked: string[];
  tail: () => string;
  /** The rules as they stand in a request, each as often as it is there. */
  counts: (text: string) => number[];
}
async function day(t: TestContext, more: Parameters<typeof teachDay>[1] = {}): Promise<Day> {
  const [talk, ada, heard, asked]: [Turn[], Turn[], string[], string[]] = [[], [], [], []];
  let stretch = 0;
  const primary = decidesBy(
    (words) => (words.startsWith('Whenever') ? { as: 'task' } : null),
    (seen) => {
      heard.push(seen.blocks.at(-1)?.body ?? '');
      return talk.shift() ?? says('All right.');
    },
  );
  const isAda = (seen: Seen): boolean => seen.head.some((h) => h.body.includes('Ada writes drawers.'));
  const d = await teachDay(t, {
    ...{ ...more, writes: () => ROUND },
    chat: (seen) => {
      if (asksCheckpoint(seen)) return says(checkpoint(`Stretch ${++stretch} is over.`));
      if (!isAda(seen)) return primary(seen);
      asked.push(textOf(seen));
      return ada.shift() ?? says('The drawer is written.');
    },
  });
  const tail = (): string => d.lines.slice(-8).join('');
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready', part);
  d.store.tx((tx) => {
    putBot(d.host, tx, {
      ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada writes drawers.\n', at: Date.now() },
    });
  });
  assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', tail());
  heard.length = 0;
  return {
    ...{ d, talk, heard, ada, asked, tail },
    counts: (text) => RULES.map((rule) => text.split(`Rule: ${rule}`).length - 1),
  };
}
const over = (d: TeachDay, count: number): Promise<void> =>
  until(`${count} runs of the other bot are over`, () => {
    const ended = "state NOT IN ('queued', 'running', 'needs_owner')";
    return d.rows(`SELECT 1 FROM runs WHERE link = 'handoff' AND ${ended}`).length === count;
  });

test('given-rules: work that is handed on has every rule in each request, over a failure, its stretches and the word of the owner', async (t) => {
  const web = await startFixtureWeb(t);
  web.set(DEAL, { body: '<p>A deal.</p>' });
  const swap: NonNullable<Parameters<typeof teachDay>[1]>['swap'] = (m) =>
    m.name === 'agent-loop' ? withShortLegs(m, 12) : m;
  const { d, talk, ada, asked, tail, counts } = await day(t, { web, swap });
  const fetches = calls('web_fetch', { op: 'fetch', urls: [`https://${DEAL}`] });
  talk.push(HANDS_ON);
  ada.push(page(1), fails, ...[2, 3, 4].map(page), fetches, fails);
  assert.equal(await d.ask(await d.thread(), 'Filing round, please.'), 'succeeded', tail());
  await over(d, 2);
  assert.equal(ada.length, 0, tail());
  assert.equal(asked.length, 7);
  for (const [n, text] of asked.entries()) {
    assert.ok(text.includes(ORDER), `its order in request ${n + 1}`);
    // The second try is told them anew. What the first one was told still stands in the talk.
    const tries = n < 2 ? 1 : 2;
    assert.deepEqual(counts(text), [tries, tries, tries], `request ${n + 1}`);
  }
  assert.ok(asked.some((text) => text.includes('An earlier try did not come to an end')));
  assert.equal(web.hits(DEAL), 0);

  // Both have failed, so it lies there until the owner says so in its talk. That run has nothing above it.
  const [task] = d.rows('SELECT state, thread_id FROM tasks WHERE root_run_id IS NOT NULL');
  assert.equal(task?.['state'], 'open');
  asked.length = 0;
  ada.push(fetches, ...[5, 6, 7, 8, 9, 10, 11].map(page));
  assert.equal(await d.ask(String(task['thread_id']), 'Go on with it.'), 'succeeded', tail());
  assert.ok(asked.length >= 9, String(asked.length));
  // Only work that the owner has begun themselves goes on in more than one stretch.
  const [legs] = d.rows(
    "SELECT max(leg) AS n FROM run_legs WHERE run_id IN (SELECT id FROM runs WHERE bot = 'ada')",
  );
  assert.ok(Number(legs?.['n']) > 1, 'it had more than one stretch');
  assert.deepEqual(counts(asked[0] ?? ''), [3, 3, 3], 'this run is told them as well');
  for (const [n, text] of asked.entries())
    assert.ok(
      counts(text).every((count) => count > 0),
      `request ${n + 1}: ${counts(text).join(', ')}`,
    );
  assert.match(asked[1] ?? '', /the owner's rule for this work forbids it: \\*"never open example\.net/);
  assert.equal(web.hits(DEAL), 0);
});

test('given-rules: a question to another bot carries them, too', async (t) => {
  const { d, talk, asked, tail, counts } = await day(t);
  talk.push(calls('consult_bot', { op: 'consult', bot: 'ada', question: 'What is in the second drawer?' }));
  assert.equal(await d.ask(await d.thread(), 'Filing round, please.'), 'succeeded', tail());
  assert.ok(asked.length > 0);
  for (const text of asked) assert.deepEqual(counts(text), [1, 1, 1]);
});

const ROADS: [string, Turn][] = [
  ['hand-off', HANDS_ON],
  [
    'part',
    calls('spawn_task', { op: 'spawn', title: 'Drawer', instructions: ORDER, tools: ['files_write'] }),
  ],
  ['question', calls('consult_bot', { op: 'consult', bot: 'ada', question: 'What is in it?' })],
];
const FILE = 'bots/primary/skills/filing-round/task.json';

test('given-rules: with more rules than can go along nothing is given away, and the bot is told why', async (t) => {
  const { d, talk, heard, tail } = await day(t);
  const task = d.task('filing-round') as TaskJson;
  const [rule] = task.rules;
  assert.ok(rule);
  // Few enough bytes for its file, and too many for what goes along with a part.
  const rules = Array.from({ length: 14 }, (_, n) => ({
    ...rule,
    ...{ id: `r${n + 1}`, words: `never write about drawer ${n + 1}${' or what lies in it'.repeat(60)}` },
  }));
  d.store.tx((tx) =>
    d.host.port('homeRepo').commitIn(tx, {
      ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'test' } },
      files: [{ path: FILE, text: `${JSON.stringify({ ...task, rules }, null, 2)}\n` }],
    }),
  );
  for (const [name, turn] of ROADS) {
    talk.push(turn);
    heard.length = 0;
    assert.equal(await d.ask(await d.thread(), 'Filing round, please.'), 'succeeded', tail());
    assert.match(heard.at(-1) ?? '', /rules for this work take \d+ tokens[^]*Do the work yourself/, name);
  }
  assert.deepEqual(d.rows('SELECT id FROM runs WHERE link IS NOT NULL'), []);
  assert.deepEqual(d.rows('SELECT id FROM tasks'), []);
});

test('given-rules: while the rules cannot be read nothing goes out, and handed-on work waits for the owner', async (t) => {
  const { d, talk, heard, ada, asked, tail } = await day(t);
  let isBroken = false;
  const repo = d.host.port('homeRepo');
  const view = repo.view.bind(repo);
  repo.view = (r) => {
    const found = view(r);
    if (found === null || !isBroken) return found;
    return {
      commit: found.commit,
      list: (folder) => found.list(folder),
      files: (folder) => found.files(folder),
      read: (path) => (path === FILE ? '{"v":' : found.read(path)),
    };
  };
  const breaks = (turn: Turn): Turn => ({
    get events() {
      isBroken = true;
      return turn.events;
    },
  });
  for (const [name, turn] of ROADS) {
    isBroken = false;
    talk.push(breaks(turn));
    heard.length = 0;
    await d.ask(await d.thread(), 'Filing round, please.');
    assert.match(heard.at(-1) ?? '', /rules for this work cannot be read now/, `${name}: ${tail()}`);
  }
  assert.deepEqual(d.rows('SELECT id FROM runs WHERE link IS NOT NULL'), []);

  // It has gone out, and its second try finds no rules: it is not begun, and both talks are told.
  isBroken = false;
  talk.push(HANDS_ON);
  ada.push(breaks(fails));
  assert.equal(await d.ask(await d.thread(), 'Filing round, please.'), 'succeeded', tail());
  await over(d, 2);
  assert.equal(asked.length, 1, 'no request without them');
  const [stuck] = d.rows("SELECT body FROM cards WHERE kind = 'notice' AND body LIKE '%task_stuck%'");
  assert.match(String(stuck?.['body']), /Ada has not begun with[^]*could not be read whole/);
  const lines = d.rows("SELECT blocks FROM messages WHERE role = 'system'").map((m) => String(m['blocks']));
  assert.ok(
    lines.some((line) => line.includes('was not begun')),
    lines.join('\n'),
  );
  assert.deepEqual(
    d.rows('SELECT state FROM tasks').map((x) => x['state']),
    ['open'],
  );
});

test('given-rules: into another space they go only with the yes of the owner, who reads them on the card', async (t) => {
  const { d, talk, asked, tail, counts } = await day(t, { spaces: ['personal', 'work'] });
  const entries = d.rows("SELECT key, value FROM policy_items WHERE kind = 'provider_entry'");
  d.store.tx((tx) => {
    for (const e of entries) {
      const value = {
        ...(JSON.parse(String(e['value'])) as JsonObject),
        dataClasses: ['public', 'personal', 'work'],
      };
      signed(tx, { kind: 'provider_entry', key: String(e['key']), value, at: Date.now(), version: 1 });
    }
    putBot(d.host, tx, {
      ...{ slug: 'bo', spaces: ['personal', 'work'], soul: 'Ada writes drawers.\n', at: Date.now() },
    });
  });
  const forward: JsonObject = { op: 'handoff', bot: 'bo', space: 'work', forwardMessageId: 'last' };
  talk.push(calls('task', forward));
  // Their own message alone would go unasked, but the rules are more than that message.
  assert.equal(await d.ask(await d.thread(), 'Filing round, please.'), 'needs_owner', tail());
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval'");
  for (const rule of RULES) assert.ok(String(card?.['body']).includes(rule), rule);
  assert.deepEqual(asked, []);
  await d.settled(await d.approve(), 'needs_owner');
  await over(d, 1);
  for (const text of asked) assert.deepEqual(counts(text), [1, 1, 1]);
});

test('given-rules: nothing goes to anybody while the part that would tell its rules is missing', async (t) => {
  const { d, tail } = await day(t);
  const [filing, plain] = [await d.thread(), await d.thread()];
  assert.equal(await d.ask(filing, 'Filing round, please.'), 'succeeded', tail());
  assert.equal(await d.ask(plain, 'Good morning.'), 'succeeded', tail());
  const runOf = (thread: string): string =>
    String(d.rows('SELECT id FROM runs WHERE thread_id = ?', thread)[0]?.['id']);
  const [ruled, free] = [runOf(filing), runOf(plain)];
  const along = d.store.readTx((r) => d.host.port('taskBlock')(r, ruled)) ?? '';
  for (const rule of RULES) assert.ok(along.includes(rule), rule);
  await d.stop();
  const next = await wholeDaemon(t, () => says('Hello.'), {
    missing: 'tasks',
    again: {
      ...{ root: d.root, secrets: Object.fromEntries(d.mac.secrets) },
      mac: { memory: d.mac.memory, vault: d.mac.vault },
    },
  });
  const block = next.host.port('taskBlock');
  next.store.readTx((r) => {
    assert.throws(() => block(r, ruled), { code: 'policy_blocked', details: { reason: 'task_rules' } });
    assert.equal(block(r, free), null, 'work without a rule goes on');
  });
});
