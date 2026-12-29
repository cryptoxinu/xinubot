import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import {
  NOT_SAID,
  type Settles,
  forget,
  isOver,
  item,
  namedIn,
  row,
  settledIn,
} from '../support/capture-lab.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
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

/** What a model does with a secret that it sees after all. */
const CATCHES: Turn = {
  events: [
    {
      tool_call: {
        name: 'tool_call',
        args: { op: 'call', name: 'vault_catch', operation: 'catch', args: { quote: 'grey herons at dawn' } },
      },
    },
    { stop: 'tool_calls' },
  ],
};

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
  ...Object.fromEntries(
    ['ramipril', 'metformin', 'lisinopril'].flatMap((name) => {
      const dose = (value: string, more: JsonObject = {}): JsonObject =>
        item({ predicate: `medication/${name}`, value, sensitive: true, ...more });
      const now = dose('10 mg', { updates: row(`5 mg ${name} every day`) });
      return [
        [`I take 5 mg ${name}`, dose(`5 mg ${name}`)],
        [`changed my ${name} to 10 mg`, now],
        [`It is 10 mg ${name}`, now],
      ];
    }),
  ),
  'maybe Porto': item({ predicate: 'trip', value: 'Porto', stance: 'guessed' }),
  'herons at dawn': item({ subject: 'the harbour', predicate: 'saying', value: 'grey herons at dawn' }),
  'Lisbon in May': item({ predicate: 'trip', value: 'Lisbon in May', updates: row('Porto') }),
};
/** What the owner's words end: where the umbrella was, a dose, and the trip that they only considered. */
const settles: Settles = (note, words) =>
  /umbrella|trip|medication/.test(note.line) ? isOver(words) : NOT_SAID(note, words);
const reading = (seen: Seen): Turn => {
  const over = settledIn(textOf(seen), settles);
  if (over !== null) return says(JSON.stringify(over));
  const said = saidIn(seen);
  const found = Object.entries(FINDS).flatMap(([words, i]) => (said.includes(words) ? [i] : []));
  const items = said.startsWith('Forget') ? [forget('saving for a boat')] : found;
  return says(JSON.stringify({ items: namedIn(textOf(seen), items) }));
};

/** The writer answers what it finds, and the model of the chat makes a bot when it is asked for one. */
const answers = (seen: Seen): Turn => {
  if (seen.model === BACKGROUND) return reading(seen);
  const last = seen.blocks.at(-1)?.text ?? '';
  if (last.includes('it is the word for the alarm')) return CATCHES;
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
  assert.match(now, /\| "in the car" \|.* earlier: "behind the door" said on /);
  assert.doesNotMatch(now, /not settled/);
  assert.deepEqual(facts(d), ['behind the door (over)', 'a boat', 'in the car']);

  await say(d, 'Forget that I am saving for a boat.');
  await until('the forgetting', () => d.rows('SELECT 1 FROM tombstones').length > 0);
  assert.equal(await say(d, saving), '');
  assert.doesNotMatch(d.lines.join(''), /umbrella|behind the door|in the car|a boat/);
});

test('daemon.changed: a debt that may be paid back is told with what was said of it, and a plan that gave way as earlier', async (t) => {
  const d = await withReader(t);
  await say(d, 'I owe Nora 250 euros for the tickets, and I owe Idris 80 euros.');
  await say(d, 'In May maybe Porto.');
  const owed = 'What do I owe Nora?';
  assert.match(await say(d, owed), /250 euros/);

  await say(d, 'By the way, Nora and I are even.');
  await say(d, "It's Lisbon in May, booked.");
  const both = await say(d, owed);
  assert.match(both, /not settled: [^|]*Nora and I are even[^|]* or [^|]*"250 euros" said on /);
  assert.equal(both.split('\n').filter((l) => l.includes('250 euros')).length, 1, 'in no line of its own');
  assert.match(await say(d, 'What do I owe Idris?'), /80 euros/);
  const trip = await say(d, 'Which trip is there in May?');
  assert.match(trip, /\| "Lisbon in May" \|.* earlier: "Porto" said on /);
  assert.deepEqual(facts(d), [
    ...['250 euros', '80 euros', 'Porto (over)', 'By the way, Nora and I are even.', 'Lisbon in May'],
  ]);
  assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'question'").length, 0, 'and nothing was asked');
});

test('daemon.unsettled: a new dose counts at once, and one that the owner has taken back is told with both its days until they have answered', async (t) => {
  const d = await withReader(t);
  const DAYS = 86_400_000;
  const question = (state = 'open'): { id: string; options: string[] } => {
    const all = d.rows(
      "SELECT id, body FROM cards WHERE kind = 'question' AND state = ? ORDER BY rowid",
      state,
    );
    const { options } = JSON.parse(String(all.at(-1)?.['body'])) as { options: string[] };
    return { id: String(all.at(-1)?.['id']), options };
  };
  const tap = async (n: number): Promise<void> => {
    const { id, options } = question();
    await d.phone.answer(id, { option: options.at(n) ?? '' });
    await until(
      'the answer',
      () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'answered' AND target = ?", id).length === 1,
    );
  };
  const both = (name: string): RegExp =>
    new RegExp(
      `not settled: "10 mg(?: ${name})?" said on (\\S+)(?: in "[^"]*")? or (?:medication )?"5 mg ${name} every day" said on ([\\d-]+)(?: in "[^"]*")?\\. Tell each`,
    );
  /** What a new talk is given of a dose: the lines that name it, and whether each says that it is not settled. */
  const dose = async (name: string): Promise<{ lines: string[]; open: boolean[] }> => {
    const lines = (await say(d, `What is my ${name} dose?`)).split('\n').filter((l) => l.includes(name));
    for (const l of lines.filter((x) => x.includes('not settled'))) {
      const [, now = '', then = ''] = both(name).exec(l) ?? assert.fail(l);
      assert.ok(now > then, 'the newer first, each with its day');
    }
    return { lines, open: lines.map((l) => l.includes('not settled')) };
  };
  const change = async (name: string): Promise<void> => {
    await say(d, `I take 5 mg ${name} every day.`);
    d.later(25 * DAYS);
    await say(d, `The doctor changed my ${name} to 10 mg.`);
  };
  /** The one line about the last change, and its undo: both hold again, and the owner is asked. */
  const line = (): { id: string; text: string } => {
    const [last] = d.rows(
      "SELECT id, body ->> 'text' AS text FROM cards WHERE body ->> 'code' = 'memory_settled' ORDER BY rowid DESC LIMIT 1",
    );
    return { id: String(last?.['id']), text: String(last?.['text']) };
  };
  const takeBack = (): Promise<unknown> => d.phone.answer(line().id, { action: 'undo' });

  await change('ramipril');
  assert.equal(line().text, 'Ramipril: 5 mg before, 10 mg now.');
  assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'question'").length, 0, 'and nothing was asked');
  assert.deepEqual((await dose('ramipril')).open, [false]);
  await takeBack();
  const before = await dose('ramipril');
  assert.deepEqual(before.open, [true], 'both in one line');
  assert.match(before.lines.join(), /The owner is asked on a card/);
  // Another bot is told of it when the owner asks that very bot (rule 34), and in the other space nobody is.
  assert.match(await say(d, 'What is my ramipril dose?', 'ada'), both('ramipril'));
  assert.equal(await say(d, 'What is my ramipril dose?', 'primary', 'work'), '');
  await tap(0);
  const after = await dose('ramipril');
  assert.deepEqual(after.open, [false]);
  assert.match(after.lines.join(), /earlier: (?:medication )?"5 mg ramipril every day" said on /);

  await change('metformin');
  await takeBack();
  await tap(-1);
  assert.deepEqual((await dose('metformin')).open, [false, false], 'the owner takes both');

  await change('lisinopril');
  await takeBack();
  const { id } = question();
  d.store.tx((tx) => tx.updateCard(id, { state: 'expired' }));
  const [once, twice] = [await dose('lisinopril'), await dose('lisinopril')];
  assert.deepEqual([once.open, twice.open], [[true], [true]], 'nobody has answered');
  assert.match(once.lines.join(), /has not answered: ask once more, here/);
  assert.doesNotMatch(twice.lines.join(), /ask once more/);

  // The owner says it in the talk, and that settles it.
  await say(d, 'It is 10 mg lisinopril.');
  assert.equal(question('expired').id, id);
  const settled = await dose('lisinopril');
  assert.deepEqual(settled.open, [false]);
  assert.match(settled.lines.join(), /earlier: (?:medication )?"5 mg lisinopril every day" said on /);

  // The line about it has an undo: both hold again, and the question is back.
  assert.equal(line().text, 'Lisinopril: 5 mg before, 10 mg now.');
  await takeBack();
  assert.deepEqual((await dose('lisinopril')).open, [true]);
  assert.deepEqual(question().options, ['Yes, 10 mg instead of 5 mg', 'Keep both']);
});

test('daemon.vault: what goes to the vault is in no memory, also when the owner gives it there later', async (t) => {
  const d = await withReader(t);
  const memory = (): string =>
    ['facts', 'chunks', 'recall_log', 'memory_audit', 'tombstones', 'recall_fts']
      .map((table) => JSON.stringify(d.rows(`SELECT * FROM ${table}`)))
      .join('\n');
  await say(d, 'My Netflix login is sam@example.com / Trout77!x and I am saving for a boat.');
  await say(d, 'Remember that my card is 4111 1111 1111 1111.');
  await say(d, 'Remember that the door code is 48-21-07.');
  assert.deepEqual(facts(d), ['a boat']);
  assert.doesNotMatch(memory(), /Trout77|4111 1111|48-21-07/);
  // The stand-in of the vault is only in the log of what was asked, as it stands in the message.
  const texts = d.rows('SELECT value AS text FROM facts UNION ALL SELECT text FROM chunks');
  assert.doesNotMatch(JSON.stringify(texts), /vault|sam@example/);
  assert.ok(d.script.seen.every((s) => !/Trout77|4111 1111|48-21-07/.test(JSON.stringify(s))));

  // Nothing in it looks like a secret, so memory keeps it, until the owner says that it is one.
  await say(d, 'We have a saying about the harbour, grey herons at dawn.');
  const saying = 'What is our saying about the harbour?';
  assert.match(await say(d, saying), /"grey herons at dawn"/);
  const [m] = d.rows("SELECT id FROM messages WHERE blocks LIKE '%a saying about the harbour, grey%'");
  d.later(60_000);
  await d.phone.change('POST', '/vault/save', { messageId: String(m?.['id']) });
  await until('memory lets go of it', () => !/herons/.test(memory()));
  await d.host.port('purger').idle();
  assert.equal(await say(d, saying), '');
  assert.deepEqual(facts(d), ['a boat']);
  assert.match(await say(d, 'What am I saving for?'), /"a boat"/);

  // "Don't keep that" of the vault is a purge of its own, and none that memory has to end.
  const [item] = d.rows("SELECT id FROM vault_items WHERE title = 'Netflix'");
  const id = String(item?.['id']);
  await d.phone.change('POST', `/vault/items/${id}/forget`);
  await d.host.port('purger').resume();
  assert.doesNotMatch(d.lines.join(''), /purge\.waits/);
  const lines = d.host.port('purger').entries();
  assert.ok(lines.some((e) => e.kind === 'purge' && e.refs.join() === id));
});

test('daemon.caught: what the model that answers puts into the vault goes out of memory as well', async (t) => {
  const d = await withReader(t);
  const held = (): string[] =>
    finds(
      'grey herons at dawn',
      new Map<string, Buffer | string>([...filesIn(d.root), ...withTables(d.root, ({ tables }) => tables)]),
    );
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'We have a saying about the harbour, grey herons at dawn.'), 'succeeded');
  await read(d);
  assert.deepEqual(facts(d), ['grey herons at dawn']);
  assert.ok(held().length > 0);

  d.later(60_000);
  assert.equal(await d.ask(thread, 'By the way, it is the word for the alarm.'), 'succeeded', latest(d));
  assert.equal(d.rows("SELECT 1 FROM vault_items WHERE origin = 'caught'").length, 1, latest(d));
  await until('memory lets go of it', () => facts(d).length === 0);
  await d.host.port('purger').idle();
  assert.deepEqual(held(), []);
  assert.equal(await say(d, 'What is our saying about the harbour?'), '');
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
