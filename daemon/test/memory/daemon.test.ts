import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { forget, item, namedIn, row } from '../support/capture-lab.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const textOf = (seen: Seen): string => seen.blocks.map((b) => b.text ?? '').join('\n');
const saidIn = (seen: Seen): string =>
  /<owner_said>\n([\s\S]*)\n<\/owner_said>/.exec(textOf(seen))?.[1] ?? '';

const newBot = (slug: string, spaces: string[]): Turn => ({
  events: [
    {
      tool_call: {
        name: 'tool_call',
        args: {
          ...{ op: 'call', name: 'bot_admin', operation: 'create' },
          args: { slug, spaces, name: slug, soul: 'You read a lot.\n', reason: 'You asked for a reader' },
        },
      },
    },
    { stop: 'tool_calls' },
  ],
});

/** What the reading finds, by a word that the owner says. */
const FINDS: Record<string, JsonObject> = {
  'I am saving for a boat': item({ predicate: 'saving_for', value: 'a boat' }),
  'umbrella is behind': item({ subject: 'the umbrella', predicate: 'place', value: 'behind the door' }),
  'umbrella is in the car': item({
    ...{ subject: 'the umbrella', predicate: 'place', value: 'in the car' },
    updates: row('behind the door'),
  }),
  'I owe Nora 250 euros': item({ predicate: 'debt/nora', value: '250 euros', sensitive: true }),
  'I owe Idris 80 euros': item({ predicate: 'debt/idris', value: '80 euros', sensitive: true }),
  'Nora and I are even': item({
    ...{ predicate: 'debt/nora', value: '', stance: 'done', span: 'Nora and I are even' },
    ...{ sensitive: true, updates: row('250 euros') },
  }),
  'maybe Porto': item({ predicate: 'trip', value: 'Porto', stance: 'guessed' }),
  'Lisbon in May': item({ predicate: 'trip', value: 'Lisbon in May', updates: row('Porto') }),
};
const reading = (seen: Seen): Turn => {
  const said = saidIn(seen);
  const found = Object.entries(FINDS).flatMap(([words, i]) => (said.includes(words) ? [i] : []));
  const items = said.startsWith('Forget') ? [forget('saving for a boat')] : found;
  return says(JSON.stringify({ items: namedIn(textOf(seen), items) }));
};

/** The writer answers what it finds, and the model of the chat makes a bot when it is asked for one. */
const answers = (seen: Seen): Turn => {
  if (seen.model === BACKGROUND) return reading(seen);
  const last = seen.blocks.at(-1)?.text ?? '';
  return last.includes('Make me a reader') ? newBot('ada', ['personal']) : says('Fine.');
};

/** What memory gave to the last question that a bot was asked. */
function given(d: WholeDaemon): string {
  const last = d.script.seen.findLast((s) => s.model === 'main');
  assert.ok(last !== undefined);
  return last.blocks.map((b) => /<recall[ >][^]*?<\/recall>/.exec(b.text ?? '')?.[0] ?? '').join('');
}
/** Every row that was kept, in the order it came. */
const facts = (d: WholeDaemon): string[] =>
  d
    .rows('SELECT predicate, value, valid_to FROM facts ORDER BY created_at, id')
    .map((r) => `${r['value'] as string}${r['valid_to'] === null ? '' : ' (over)'}`);
const read = (d: WholeDaemon): Promise<void> =>
  until('the reading', () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0);
const latest = (d: WholeDaemon): string => d.lines.slice(-8).join('');

/** A message in a chat of its own, so that only memory can carry what was said before. Gives what memory gave to it. */
async function say(d: WholeDaemon, text: string, bot = 'primary', space = 'personal'): Promise<string> {
  const { thread } = await d.phone.change('POST', '/threads', { bot, space });
  assert.equal(await d.ask((thread as { id: string }).id, text), 'succeeded', latest(d));
  const had = given(d);
  await read(d);
  return had;
}

async function withReader(t: TestContext): Promise<WholeDaemon> {
  const d = await wholeDaemon(t, answers, { background: true, spaces: ['personal', 'work'] });
  assert.equal(await d.host.need('memory'), 'ready', latest(d));
  assert.equal(await d.ask(await d.thread(), 'Make me a reader.'), 'needs_owner', latest(d));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', latest(d));
  return d;
}

test('daemon.memory: said in passing, known to the right bots only, corrected and forgotten', async (t) => {
  const d = await withReader(t);
  await say(d, 'Good morning! The umbrella is behind the door again, and it rains. What is on today?');
  const umbrella = 'Where is the umbrella?';
  for (const bot of ['primary', 'ada']) assert.match(await say(d, umbrella, bot), /"behind the door"/, bot);
  assert.equal(await say(d, umbrella, 'primary', 'work'), '', 'nothing of it in the other space');

  await say(d, 'Just between us, I am saving for a boat.');
  const saving = 'What am I saving for?';
  assert.match(await say(d, saving), /"a boat"/);
  assert.equal(await say(d, saving, 'ada'), '', 'the other bot was not told');

  await say(d, 'By the way, the umbrella is in the car now.');
  const now = await say(d, umbrella, 'ada');
  assert.match(now, /"in the car"/);
  assert.doesNotMatch(now, /behind the door/);
  assert.deepEqual(facts(d), ['behind the door (over)', 'a boat', 'in the car']);

  await say(d, 'Forget that I am saving for a boat.');
  await until('the forgetting', () => d.rows('SELECT 1 FROM tombstones').length > 0);
  assert.equal(await say(d, saving), '');
  assert.doesNotMatch(d.lines.join(''), /umbrella|behind the door|in the car|a boat/);
});

test('daemon.over: a debt that was paid back and a plan that was only considered are in force no more', async (t) => {
  const d = await withReader(t);
  await say(d, 'I owe Nora 250 euros for the tickets, and I owe Idris 80 euros.');
  await say(d, 'In May maybe Porto.');
  const owed = 'What do I owe Nora?';
  assert.match(await say(d, owed), /250 euros/);

  await say(d, 'By the way, Nora and I are even.');
  await say(d, "It's Lisbon in May, booked.");
  assert.doesNotMatch(await say(d, owed), /250 euros/);
  assert.match(await say(d, 'What do I owe Idris?'), /80 euros/);
  const trip = await say(d, 'Which trip is there in May?');
  assert.match(trip, /Lisbon/);
  assert.doesNotMatch(trip, /Porto/);
  assert.deepEqual(facts(d), [
    ...['250 euros (over)', '80 euros', 'Porto (over)', '(none)', 'Lisbon in May'],
  ]);
  assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'question'").length, 0, 'and nothing was asked');

  // One line says what became of the money, and its undo takes that back.
  const [told] = d.rows("SELECT id, body FROM cards WHERE body ->> 'code' = 'memory_settled'");
  assert.match(String(told?.['body']), /Nora's 250 euros: settled/);
  await d.phone.answer(String(told?.['id']), { action: 'undo' });
  assert.match(await say(d, owed), /250 euros/);
});

test('daemon.routes: the memory sheet over the real gateway, from the first look to the purge', async (t) => {
  const d = await withReader(t);
  type Row = JsonObject & { ref: string; value: string; knownTo: string[] | null };
  const look = async (more = ''): Promise<Row[]> => {
    const answer = await d.phone.call('GET', `/memory/search?space=personal${more}`);
    return (answer['items'] ?? answer['known']) as Row[];
  };
  const post = (route: string, body: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', `/memory/${route}`, body);

  const added = await post('facts', {
    ...{ space: 'personal', bot: 'primary', text: 'The umbrella is behind the door.', to: 'all' },
  });
  assert.equal(added['status'], 'applied');
  const id = added['id'] as string;
  const [row] = await look('&q=umbrella');
  assert.deepEqual([row?.ref, row?.value, row?.knownTo], [id, 'behind the door', null]);
  assert.deepEqual(await look('&bot=ada').then((r) => r.map((x) => x.ref)), [id]);

  const { auditId } = await post('audience', { refs: [id], to: 'bot', bot: 'primary' });
  assert.deepEqual(await look('&bot=ada'), []);
  assert.equal(await say(d, 'Where is the umbrella?', 'ada'), '');
  await post('audience', { undo: auditId as string });
  assert.match(await say(d, 'Where is the umbrella?', 'ada'), /"behind the door"/);

  const { tombstoneId } = await post('forget', { refs: [id], reason: 'not needed' });
  assert.equal((await look())[0]?.['tombstoneId'], tombstoneId);
  assert.equal(await say(d, 'Where is the umbrella?'), '');
  await post('forget', { undo: tombstoneId as string });
  assert.match(await say(d, 'Where is the umbrella?'), /"behind the door"/);

  const card = await d.phone.call('GET', `/memory/search?places=1&refs=${id}`);
  assert.ok(JSON.stringify(card).includes('behind the door'), 'the card says what goes');
  await assert.rejects(post('purge', { refs: [id] }), /invalid_argument|approval/);
  const authority = d.phone.own({ kind: 'purge', refs: [id] }) as unknown as JsonObject;
  await post('purge', { refs: [id], authority });
  await until('the purge', () => d.rows('SELECT 1 FROM facts').length === 0);
  assert.deepEqual(await look(), []);
  assert.equal(await say(d, 'Where is the umbrella?'), '');
});

test('daemon.kill: what is being read when the daemon is killed is known after the next start', async (t) => {
  let hangs = false;
  const d = await wholeDaemon(
    t,
    (seen) =>
      seen.model === BACKGROUND && hangs
        ? { events: [{ stall_ms: 1000 }, ...reading(seen).events] }
        : answers(seen),
    // A clock that stands still: what waits for it is never answered.
    { background: true, modelClock: new FakeClock() },
  );
  const asked = (): number => d.script.seen.filter((s) => s.model === BACKGROUND).length;
  const first = await d.asProcess();
  hangs = true;
  assert.equal(await d.ask(await d.thread(), 'The umbrella is behind the door again.'), 'succeeded');
  await until('the reading begins', () => asked() === 1);
  first.child.kill('SIGKILL');
  assert.equal((await first.ended).signal, 'SIGKILL');
  assert.deepEqual(facts(d), []);
  assert.equal(d.rows('SELECT 1 FROM memory_due WHERE read = 0').length, 1);

  hangs = false;
  const second = await d.asProcess();
  for (let kept: unknown[] = []; kept.length === 0;)
    kept = (await d.phone.call('GET', '/memory/search?space=personal'))['items'] as unknown[];
  assert.equal(await d.ask(await d.thread(), 'Where is the umbrella?'), 'succeeded');
  assert.match(given(d), /"behind the door"/);
  second.child.kill('SIGTERM');
  assert.equal((await second.ended).code, 0);
  assert.deepEqual(facts(d), ['behind the door'], 'read once');

  // Another start on the same folder, with another phone.
  const third = await wholeDaemon(t, answers, { root: d.root, background: true });
  assert.match(await say(third, 'Where is the umbrella?'), /"behind the door"/);
});
