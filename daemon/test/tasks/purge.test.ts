import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { until } from '../support/model-lab.ts';
import { filesIn, finds } from '../support/spellings.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { askedToDecide, calls, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';
import { fakeTool } from '../support/tool-start.ts';

const OPENING =
  'Whenever I ask for the quokkatown clinic, check Kestrel. Never book a slot at the wombatdocks.';
/** Words of the owner that nothing but these messages has brought into the program. */
const WORDS = ['quokkatown', 'wombatdocks', 'numbatlane'];

test('tasks.purge: after a full purge with the places of the home no table, event, file or git object holds what was taught (R-528)', async (t) => {
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        ...{ title: 'Quokkatown clinic', when: 'Whenever I ask for the quokkatown clinic' },
        sources: [{ label: 'Kestrel', name: null, site: null }],
        rules: [{ words: 'Never book a slot at the wombatdocks.', check: null }],
      }),
    chat: decidesBy(
      (words) => (words.includes('numbatlane') ? { as: 'bot_rule' } : null),
      () => says('It is open.'),
    ),
  });
  const thread = await d.thread();
  const tell = async (words: string, where = thread): Promise<void> =>
    assert.equal(await d.ask(where, words), 'succeeded', d.lines.slice(-6).join(''));
  await tell(OPENING);
  await tell('Quokkatown clinic, please.');
  await tell('Good. Always say first whether numbatlane is open.');
  // A talk that never names it: the index of the skills has the task all the same.
  const other = await d.thread();
  await tell('Good morning.', other);
  const id = d.task('quokkatown-clinic')?.id ?? '';
  await d.phone.change('POST', `/tasks/primary/${id}/undo`, {});
  await d.phone.change('POST', `/tasks/primary/${id}/undo`, {});
  assert.notEqual(d.task('quokkatown-clinic'), null, 'gone and back again');

  // The id of a task says nothing, so what outlives a purge does not either.
  const kept = JSON.stringify([
    d.rows('SELECT message_id, home, task, state FROM taught'),
    d.rows('SELECT id, bot, task, version FROM task_runs'),
    d.rows("SELECT payload FROM events WHERE type = 'task.saved'"),
  ]);
  assert.match(id, /^tsk-[0-9a-z]{26}$/);
  assert.ok(kept.includes(id));
  assert.deepEqual(finds('quokkatown', new Map([['kept', kept]])), []);

  // Every message of the talk, and then whatever the card names beside them.
  const refs = d.rows('SELECT id FROM messages WHERE thread_id = ?', thread).map((x) => String(x['id']));
  type Card = { places: { ref: string; place: string; preview: string }[] };
  const card = async (): Promise<Card> =>
    (await d.phone.call('GET', `/memory/search?places=1&refs=${refs.join(',')}`)) as unknown as Card;
  const inHome = (await card()).places.filter((p) => p.place === 'home/');
  assert.deepEqual(
    inHome.map((p) => p.preview).sort(),
    [
      ...['Always say first whether numbatlane is open.'],
      'The whole task Quokkatown clinic: Whenever I ask for the quokkatown clinic',
    ].map((x) => inHome.find((p) => p.preview.includes(x))?.preview),
  );
  for (let more = (await card()).places; more.length > 0; more = (await card()).places)
    refs.push(...more.map((p) => p.ref));
  const authority = d.phone.own({ kind: 'purge', refs: refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length > 0);
  assert.equal(d.task('quokkatown-clinic'), null);
  await d.stop();
  const left = filesIn(d.root);
  assert.deepEqual(
    WORDS.flatMap((w) => finds(w, left)),
    [],
  );
});

test('tasks.purge: a title of a word or two is looked for in receipts, and not in what else the owner said', async (t) => {
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        ...{ title: 'Travel', when: 'Whenever I ask for travel' },
        sources: [{ label: 'Kestrel', name: null, site: null }],
        steps: [{ words: 'compare them', source: null }],
      }),
  });
  const own = (): string =>
    String(d.rows("SELECT max(id) AS id FROM messages WHERE role = 'owner'")[0]?.['id']);
  const other = await d.thread();
  await d.ask(other, 'My sister loves to travel in May. I have the two offers here and compare them.');
  const unrelated = own();
  const thread = await d.thread();
  await d.ask(thread, 'Whenever I ask for travel, check Kestrel, then compare them.');
  const taught = own();
  await d.ask(thread, 'Rename the Travel task to Voyages.');
  const renamed = own();
  assert.equal(d.task('travel')?.title, 'Voyages');
  const receipts = d
    .rows("SELECT id FROM messages WHERE role = 'bot' AND blocks LIKE '%\"receipt\"%' ORDER BY n")
    .map((x) => String(x['id']));
  assert.equal(receipts.length, 2);

  type Place = { ref: string; place: string; preview: string };
  const placesOf = async (ref: string): Promise<Place[]> =>
    ((await d.phone.call('GET', `/memory/search?places=1&refs=${ref}`)) as unknown as { places: Place[] })
      .places;
  for (const ref of [taught, renamed]) {
    const places = await placesOf(ref);
    assert.ok(!places.some((p) => p.ref === unrelated), 'a talk about something else is not offered');
    assert.ok(places.some((p) => receipts.includes(p.ref)));
    // The message that only gave it a new name takes all of it along, and the card says so.
    assert.match(
      places.find((p) => p.place === 'home/')?.preview ?? '',
      /^The whole task (?:Travel|Voyages): /,
    );
  }
});

test('tasks.purge: a few words that a task has too may belong to it, and the owner is asked about the whole task', async (t) => {
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        ...{ title: 'Travel', when: 'Whenever I ask for travel' },
        sources: [{ label: 'Kestrel', name: null, site: null }],
        steps: [{ words: 'compare the offers', source: null }],
      }),
  });
  await d.ask(await d.thread(), 'Compare the offers.');
  const few = String(d.rows("SELECT max(id) AS id FROM messages WHERE role = 'owner'")[0]?.['id']);
  await d.ask(await d.thread(), 'Whenever I ask for travel, check Kestrel, then compare the offers.');
  assert.notEqual(d.task('travel'), null);

  type Place = { ref: string; place: string; preview: string };
  type Card = { places: Place[]; mayHold: Place[] };
  const inHome = async (refs: string[]): Promise<{ places: Place[]; mayHold: Place[] }> => {
    const card = (await d.phone.call(
      'GET',
      `/memory/search?places=1&refs=${refs.join(',')}`,
    )) as unknown as Card;
    const of = (list: Place[]): Place[] => list.filter((p) => p.place === 'home/');
    return { places: of(card.places), mayHold: of(card.mayHold) };
  };
  const card = await inHome([few]);
  assert.deepEqual(card.places, []);
  // One tick for all of it, and none for a line: a task with a hole is none.
  assert.equal(card.mayHold.length, 1);
  const [task] = card.mayHold;
  assert.match(task?.preview ?? '', /^The whole task Travel: /);
  assert.match(task?.ref ?? '', /^path:/);

  const purge = async (refs: string[], n: number): Promise<void> => {
    const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
    await d.phone.change('POST', '/memory/purge', { refs, authority });
    await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length === n);
  };
  await purge([few], 1);
  assert.equal(d.task('travel')?.steps[0]?.text, 'compare the offers', 'without a tick it stays as it was');
  await purge([few, task?.ref ?? ''], 2);
  assert.equal(d.task('travel'), null);
});

const ACCOUNT = `acc_${'0'.repeat(25)}1`;
/** What a connector brings: it names the account, and other people wrote it. */
const mail = () =>
  fakeTool('mail', {
    newest: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: () =>
        Promise.resolve({
          content: [{ type: 'text', text: 'Orla writes: the quokkatown bill is due.' }],
          origin: 'untrusted',
          labels: { spaces: [], private: true, untrusted: true, privateSources: [`${ACCOUNT}/t7`] },
        }),
    },
  });
/** It keeps the rule that it is asked about, and reads the mail in the same run. */
function readsMail(seen: Seen): Turn {
  const last = seen.blocks.at(-1)?.body ?? '';
  if (last.includes('tool_result'))
    return last.includes('Orla writes')
      ? says('The quokkatown bill is due.')
      : calls('mail', { op: 'newest' });
  const asked = askedToDecide(seen);
  const [sentence] = (asked?.sentences ?? []).find(([, words]) => words.includes('Portuguese')) ?? [];
  if (asked === null || sentence === undefined) return calls('mail', { op: 'newest' });
  const args = { messageIds: [asked.id], sentence, as: 'bot_rule' };
  return calls('tool_call', { op: 'call', name: 'skill', operation: 'teach', args });
}

test('tasks.purge: the purge of an account takes what was read there, and nothing that the owner taught in such a run', async (t) => {
  const d = await teachDay(t, {
    tools: [mail()],
    // Its own tool stands in the place of the one that ships.
    without: ['mail'],
    writes: () =>
      proposal({
        ...{ title: 'Wine', when: 'Whenever I ask for a wine' },
        sources: [{ label: 'Vinolog', name: 'Vinolog', site: null }],
      }),
    chat: readsMail,
  });
  const thread = await d.thread();
  const tell = async (words: string, where: string): Promise<void> =>
    assert.equal(await d.ask(where, words), 'succeeded', d.lines.slice(-6).join(''));
  await tell('Whenever I ask for a wine, check Vinolog.', thread);
  await tell('Wine, please.', thread);
  await tell('Always answer in Portuguese. What is new?', await d.thread());

  const taught = () => ({
    task: d.task('wine'),
    rules: d.file('bots/primary/corrections.md'),
    rows: d.rows('SELECT * FROM taught ORDER BY message_id, from_at'),
    said: d.rows("SELECT id, blocks FROM messages WHERE role = 'owner' ORDER BY n"),
  });
  const before = taught();
  assert.notEqual(before.task, null);
  assert.match(before.rules ?? '', /Portuguese/);
  // Each of them came about in a run that has read there, or was worked on in one.
  const inRuns = `SELECT count(*) AS n FROM messages m JOIN taught t ON t.message_id = m.id
    JOIN steps s ON s.run_id = m.run_id WHERE instr(s.labels, ?) > 0`;
  assert.ok(Number(d.rows(inRuns, ACCOUNT)[0]?.['n']) > 0);
  const plans = () => d.rows('SELECT plan FROM task_runs').map((x) => x['plan']);
  assert.ok(plans().length > 0 && !plans().includes('{}'));

  const refs = [`from:${ACCOUNT}`];
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await d.host.port('purger').idle();
  assert.deepEqual(taught(), before);
  assert.deepEqual(new Set(plans()), new Set(['{}']));
  for (const table of ['messages', 'events', 'cards', 'chunks', 'task_runs'])
    assert.doesNotMatch(JSON.stringify(d.rows(`SELECT * FROM ${table}`)), /quokkatown/, table);
});
