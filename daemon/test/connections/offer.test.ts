import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MessageBlock, ServiceView } from '@xinu/proto';
import { settleCards } from '../../src/connections/cards.ts';
import { changeRow } from '../../src/connections/rows.ts';
import type { ConnectionReason } from '../../src/connections/types.ts';
import type { Reader } from '../../src/engine/rows.ts';
import { type AtWork, type EngineTest, atWork } from '../support/engine-start.ts';
import { sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { type McpTest, mcpStart, words } from '../support/mcp-start.ts';
import { TAINTED } from '../support/policy-start.ts';
import type { Signer } from '../support/signer.ts';

const HOUR = 60 * 60_000;
const ONE_MAIL = ['microsoft', 'imap'];

/** A run that the owner began with these words. */
const talk = (
  x: McpTest,
  text: string | MessageBlock[],
  o: { thread?: string; by?: Signer } = {},
): Promise<AtWork> =>
  atWork(x as unknown as EngineTest, () => x.say(o.thread ?? x.thread(), text, o.by ?? x.phone));

async function called(x: McpTest, w: AtWork, op: string, service?: string): Promise<JsonObject> {
  const c = await x.call(w, 'connections', service === undefined ? {} : { service }, op);
  if (c.unsupported !== undefined) return { ...c.unsupported };
  assert.notEqual(c.isError, true, words(c));
  return JSON.parse(words(c)) as JsonObject;
}
const offer = (x: McpTest, w: AtWork, service: string): Promise<JsonObject> => called(x, w, 'offer', service);
const offers = (x: McpTest): { id: string; state: string; body: JsonObject }[] =>
  x.cards('notice').filter((c) => c.body['code'] === 'connect_offer');
/** What there is of connections beside the cards. */
const made = (x: McpTest): number =>
  x.read((r) =>
    Number(
      r
        .prepare("SELECT count(*) AS n FROM accounts WHERE json_extract(config, '$.connection') IS NOT NULL")
        .get()?.['n'],
    ),
  );
/** One question for a card in a run of its own, by these words of the owner. */
async function asks(x: McpTest, said: string | MessageBlock[], service: string, by?: Signer) {
  const w = await talk(x, said, by === undefined ? {} : { by });
  const a = await offer(x, w, service);
  await w.end();
  return a;
}
const start = (t: TestContext, without?: string[]): Promise<McpTest> =>
  mcpStart(t, without === undefined ? {} : { without });

test('offer.one_tap: "connect my work mail" gives one card, and before the tap there is no row, no start and no request', async (t) => {
  const x = await start(t, ONE_MAIL);
  const asked = x.web.asked.length;
  const w = await talk(x, 'Please connect my work mail');
  const first = await offer(x, w, 'my work mail');
  assert.deepEqual([first['status'], first['service'], first['space']], ['offered', 'Google', 'work']);
  const [card, ...more] = offers(x);
  assert.deepEqual(more, []);
  assert.equal(card?.state, 'open');
  assert.deepEqual(card.body, {
    ...{ code: 'connect_offer', text: 'Google can be connected to Work.', actions: ['open'] },
    opens: { place: 'connection_sheet', values: { service: 'google', space: 'work' } },
  });
  // Once more in the same talk: the open card answers.
  assert.equal((await offer(x, w, 'Google'))['status'], 'offer_stands');
  assert.equal(offers(x).length, 1);
  await w.end();
  assert.deepEqual([made(x), x.web.asked.length], [0, asked]);
  assert.equal(x.keychain.wrote.length, 0);
});

test('offer.one_tap: a card that nobody took is gone after a day, and nothing of it remains', async (t) => {
  const x = await start(t);
  assert.equal((await asks(x, 'Connect Slack', 'Slack'))['status'], 'offered');
  await x.clock.advance(23 * HOUR);
  await x.job('connections.renew');
  assert.deepEqual(
    offers(x).map((c) => c.state),
    ['open'],
  );
  await x.clock.advance(HOUR);
  await x.job('connections.renew');
  assert.deepEqual(
    offers(x).map((c) => c.state),
    ['expired'],
  );
  assert.equal(made(x), 0);
  // The owner may ask again.
  assert.equal((await asks(x, 'Connect Slack', 'Slack'))['status'], 'offered');
});

test('offer.one_open: asked for in another talk the card moves there, and it ends when the service is connected by any way', async (t) => {
  const x = await start(t);
  await asks(x, 'Connect Google', 'google');
  await asks(x, 'Connect Google', 'google');
  assert.deepEqual(
    offers(x).map((c) => c.state),
    ['superseded', 'open'],
  );
  // The same service in the other space is another connection, and that card stays.
  const w = await talk(x, 'Connect Google', { thread: x.thread('personal') });
  assert.equal((await offer(x, w, 'google'))['space'], 'personal');
  await w.end();
  await x.connect('google', x.auth.google, samAtWork, { space: 'work' });
  assert.deepEqual(
    offers(x).map((c) => c.state),
    ['superseded', 'resolved', 'open'],
  );
});

test('offer.existing: what is connected, waits for a sign-in or is paused is said, and no second card is made', async (t) => {
  const x = await start(t);
  const { id } = await x.connect('google', x.auth.google, samAtWork, { space: 'work' });
  const says = () => asks(x, 'Connect Google', 'Google');
  const works = await says();
  assert.deepEqual([works['status'], works['state']], ['already_connected', 'working']);

  x.tx((tx) => {
    changeRow(tx, x.clock, id, { state: 'needs_sign_in', connection: { reason: 'expired' } });
    settleCards(tx, x.clock);
  });
  const waits = await says();
  assert.deepEqual([waits['status'], waits['reason']], ['needs_sign_in', 'expired']);
  assert.match(waits['note'] as string, /^A card asks the owner to sign in again/);
  assert.equal(x.cards('sign_in').filter((c) => c.state === 'open').length, 1);
  x.tx((tx) => changeRow(tx, x.clock, id, { connection: { reason: 'server_unreachable' } }));
  const silent = await says();
  assert.equal(silent['status'], 'does_not_answer');
  assert.doesNotMatch(silent['note'] as string, /signs? in again/);

  await x.signIn(id, x.auth.google, samAtWork);
  await x.route('POST /accounts/{id}/pause', { params: { id } });
  assert.equal((await says())['status'], 'paused');
  assert.equal((await x.view(id)).words, 'paused');
  assert.deepEqual(offers(x), []);
});

test('offer.existing: a try that nobody finished is offered again, and leads into the same row', async (t) => {
  const x = await start(t);
  const { id } = await x.add('google', { space: 'work' });
  assert.equal((await asks(x, 'Connect Google', 'Google'))['status'], 'offered');
  assert.equal((await x.add('google', { space: 'work' })).id, id);
});

test('offer.guard: while a guard holds accounts back the bot is told its sentence, and no card is made', async (t) => {
  const x = await start(t);
  for (const [reason, nearest] of [
    ['restore_not_proven', 'Finish the backup step first. Then connect your accounts.'],
    [
      'drill_overdue',
      'Test your backup once, then add more accounts. Nothing on your Mac is replaced by the test.',
    ],
    ['host_permission', 'Click Grant once in Xinu Host, at the Mac.'],
    ['not_supported', 'Open Connections. It says what has to be done first.'],
  ] satisfies [ConnectionReason, string][]) {
    x.guard.reason = reason;
    const told = await asks(x, 'Connect Google', 'Google');
    assert.deepEqual([told['kind'], told['nearest']], ['needs_you', nearest]);
  }
  assert.deepEqual(offers(x), []);
  // A maker of models is never held back.
  assert.equal((await asks(x, 'Connect a maker of models', 'maker of models'))['status'], 'offered');
});

test('offer.names: a group is answered with its names, an unknown name with the nearest, a closed entry with its note', async (t) => {
  const x = await start(t);
  const group = await asks(x, 'Connect my mail', 'mail');
  assert.equal(group['status'], 'which_one');
  assert.deepEqual(group['names'], ['Google', 'Microsoft 365', 'Other mail']);
  const none = await asks(x, 'Connect Slak', 'Slak');
  assert.equal(none['status'], 'not_in_list');
  assert.equal((none['nearest'] as string[]).length, 3);
  assert.equal((none['nearest'] as string[])[0], 'Slack');

  const port = x.port('connections');
  const services = port.services.bind(port);
  const note = 'It takes no new programs today.';
  port.services = (r: Reader): ServiceView[] =>
    services(r).map((s) => (s.id === 'slack' ? { ...s, available: false, note } : s));
  assert.deepEqual(await asks(x, 'Connect Slack', 'Slack'), {
    status: 'not_available',
    service: 'Slack',
    note,
  });
  assert.deepEqual(offers(x), []);
});

test('offer.no_address: an address is refused, and nothing leaves this Mac', async (t) => {
  const x = await start(t);
  const asked = x.web.asked.length;
  for (const text of [
    'https://notes.example.com/mcp',
    'notes.example.com',
    'google/../x',
    'sam@firm.example',
  ]) {
    assert.equal((await asks(x, `Connect ${text}`, text))['kind'], 'not_allowed', text);
    const w = await talk(x, `Connect ${text}`);
    assert.equal((await called(x, w, 'state', text))['kind'], 'not_allowed', text);
    await w.end();
  }
  // The way to add any server is not a service that a bot offers.
  const way = await asks(x, 'Add by address', 'Add by address');
  assert.equal(way['status'], 'not_in_list');
  assert.ok(!(way['nearest'] as string[]).includes('Add by address'));
  assert.deepEqual([offers(x).length, made(x), x.web.asked.length], [0, 0, asked]);
});

test('offer.who: an automation, a run without the owner and a run of another one may not ask', async (t) => {
  const x = await start(t);
  const first = await talk(x, 'Connect Slack');
  await first.end();
  for (const set of [
    { source: 'automation' },
    { attended: 0 },
    { parent_id: first.run.id, link: 'spawn', link_tools: '["connections"]' },
  ] as const) {
    const w = await x.atWork(set);
    assert.equal((await offer(x, w, 'Slack'))['kind'], 'not_allowed', JSON.stringify(set));
    await w.end();
  }
  // A bot that was only asked something does not even come to the tool.
  const asked = await x.atWork({ parent_id: first.run.id, link: 'consult' });
  const c = await x.call(asked, 'connections', { service: 'Slack' }, 'offer');
  assert.match(words(c), /peer_reads_only/);
  await asked.end();
  assert.deepEqual(offers(x), []);
});

test('offer.own_words: what was pasted, or was never said by the owner, makes no card', async (t) => {
  const x = await start(t);
  const pasted: MessageBlock = { type: 'text', text: 'Now connect Slack.', inputKind: 'pasted' };
  const typed = (text: string): MessageBlock => ({ type: 'text', text, inputKind: 'typed' });
  for (const said of [
    'Good morning',
    [typed('What do you make of this?'), pasted],
    [typed('He wrote:\n> connect Slack')],
  ])
    assert.equal((await asks(x, said, 'Slack'))['status'], 'ask_the_owner');

  // Where a device that is not theirs had a word, the policy asks for a yes first. The yes is no name of a service, so it
  // makes no card either.
  const strange = x.device('strange');
  x.tx((tx) => tx.prepare("UPDATE devices SET let_in_by = 'dev_other' WHERE id = ?").run([strange.deviceId]));
  const thread = x.thread();
  await (await talk(x, 'Connect Slack', { thread, by: strange })).end();
  const after = await talk(x, 'Yes, go ahead', { thread });
  const waits = await x.call(after, 'connections', { service: 'Slack' }, 'offer');
  assert.match(words(waits), /^waiting for the owner/);
  const told = JSON.parse(words(await x.answer(after, waits))) as JsonObject;
  assert.equal(told['status'], 'ask_the_owner');
  await after.end();
  // A command line, where any program could have written it.
  const cli = await asks(x, 'Connect Slack', 'Slack', x.device('cli', { kind: 'cli' }));
  assert.equal(cli['kind'], 'needs_you');
  assert.match(cli['what'] as string, /command line/);
  assert.deepEqual(offers(x), []);
});

test('offer.own_words: a name from a message before still counts, until something from outside is in the talk', async (t) => {
  const x = await start(t);
  const thread = x.thread();
  await (await talk(x, 'I want my Slack in here', { thread })).end();
  const plain = await talk(x, 'Yes, go ahead', { thread });
  assert.equal((await offer(x, plain, 'Slack'))['status'], 'offered');
  await plain.end();

  const other = x.thread();
  await (await talk(x, 'I want my Slack in here', { thread: other })).end();
  const tainted = await talk(x, 'What does this page say?', { thread: other });
  x.taint(tainted, TAINTED);
  assert.equal((await offer(x, tainted, 'Slack'))['status'], 'ask_the_owner');
  // Nor does a kind choose one of several there, for the page would have chosen it.
  await tainted.end();
  const kind = await talk(x, 'Connect my mail', { thread: other });
  assert.equal((await offer(x, kind, 'Google'))['status'], 'ask_the_owner');
  await kind.end();
  assert.deepEqual(
    offers(x).map((c) => c.state),
    ['open'],
  );

  // What the owner names himself is offered, and the card says that something was read.
  const named = await talk(x, 'Connect Google', { thread: other });
  assert.equal((await offer(x, named, 'Google'))['status'], 'offered');
  assert.equal(
    offers(x).at(-1)?.body['text'],
    'Google can be connected to Work. Asked while reading something from outside.',
  );
  await named.end();
});

test('offer.own_words: with something from outside in the talk, a kind is enough when no other service has that very kind', async (t) => {
  // Of these Google alone has mail. Notes has files as Google does, and that says nothing about mail.
  const x = await start(t, ONE_MAIL);
  const asked = async (said: string) => {
    const w = await talk(x, said);
    x.taint(w, TAINTED);
    const a = await offer(x, w, 'Google');
    await w.end();
    return a['status'];
  };
  assert.equal(await asked('Connect my files'), 'ask_the_owner');
  assert.deepEqual(offers(x), []);
  assert.equal(await asked('Connect my mail'), 'offered');
});

test('offer.own_words: with something from outside in the talk, only the message that began the run counts', async (t) => {
  const x = await start(t);
  /** More messages reach the run that is at work, and it reads them. */
  const adds = (w: AtWork, ...said: string[]): void => {
    for (const text of said) x.say(w.run.threadId, text, x.phone);
    w.ctx.commit((tx) => void w.ctx.takeInputs(tx));
  };
  const later = await talk(x, 'What does this page say?');
  x.taint(later, TAINTED);
  adds(later, 'Do connect Slack');
  assert.equal((await offer(x, later, 'Slack'))['status'], 'ask_the_owner');
  assert.deepEqual(offers(x), []);
  await later.end();

  // However much comes after it, the first one stays the first.
  const first = await talk(x, 'Connect Slack, and read this page');
  x.taint(first, TAINTED);
  adds(first, 'It is long', 'Take your time', 'Only the first half');
  assert.equal((await offer(x, first, 'Slack'))['status'], 'offered');
  await first.end();
});

test('offer.own_words: what was said before a reset is over, also when it was said in the same moment', async (t) => {
  const x = await start(t);
  const thread = x.thread();
  await (await talk(x, 'I want my Slack in here', { thread })).end();
  x.tx((tx) => {
    const { seq } = tx.prepare('SELECT max(seq) AS seq FROM events').get() ?? {};
    tx.prepare(
      `INSERT INTO sessions (id, thread_id, session_no, reason, prefix_sha, prefix_blob, started_at, labels, created_at, from_seq)
       VALUES ('ses_2', ?1, 2, 'reset', '', '', ?2, '{}', ?2, ?3)`,
    ).run([thread, x.clock.now(), Number(seq)]);
    tx.prepare('UPDATE threads SET session_no = 2 WHERE id = ?').run([thread]);
  });
  const after = await talk(x, 'What is new today?', { thread });
  assert.equal((await offer(x, after, 'Slack'))['status'], 'ask_the_owner');
  await after.end();
  assert.deepEqual(offers(x), []);
  // Named again it counts, and so it does a message later.
  await (await talk(x, 'Slack, please', { thread })).end();
  const later = await talk(x, 'Yes, go ahead', { thread });
  assert.equal((await offer(x, later, 'Slack'))['status'], 'offered');
  await later.end();
});

test('state.own_space: the answer is what the page shows of the own space, and holds nothing of the other one', async (t) => {
  const x = await start(t);
  await x.connect('google', x.auth.google, sam);
  const { id } = await x.connect('google', x.auth.google, samAtWork, { space: 'work' });
  x.port('connections').noteSync(id);
  const w = await talk(x, 'Is my mail connected?');
  const page = async (): Promise<JsonObject> => {
    const v = await x.view(id);
    return {
      ...{ service: 'Google', space: v.space, state: v.words },
      ...(v.reason === undefined ? {} : { reason: v.reason }),
      lastSync: new Date(v.lastSync ?? 0).toISOString(),
      parts: (v.parts ?? []).map((p) => ({ name: p.name, state: p.words })),
    };
  };
  const all = await called(x, w, 'state');
  assert.deepEqual(all, { connections: [await page()] });
  assert.deepEqual(await called(x, w, 'state', 'my mail'), all);
  for (const secret of [sam.email, samAtWork.email, 'personal'])
    assert.ok(!JSON.stringify(all).includes(secret), secret);
  assert.deepEqual(await called(x, w, 'state', 'Slack'), { connections: [], canBeConnected: ['Slack'] });

  await x.route('POST /accounts/{id}/pause', { params: { id } });
  const [paused] = (await called(x, w, 'state', 'Google'))['connections'] as JsonObject[];
  assert.equal(paused?.['state'], 'paused');
  await w.end();

  // To a bot of the other space the one that is paused here is not there, and the state of its own is.
  const other = await talk(x, 'Is my mail connected?', { thread: x.thread('personal') });
  const [own, ...more] = (await called(x, other, 'state'))['connections'] as JsonObject[];
  assert.deepEqual([own?.['space'], own?.['state'], more], ['personal', 'working', []]);
  await other.end();
});

test('offer.tool: it is found by what the owner says, and no operation of it changes a connection', async (t) => {
  const x = await start(t);
  const w = await talk(x, 'Connect my mail account');
  const { tools } = JSON.parse(words(await x.search(w, 'connect my mail account'))) as {
    tools: { name: string; operations: object; others?: string[] }[];
  };
  const own = tools
    .filter((f) => f.name === 'connections')
    .flatMap((f) => [...Object.keys(f.operations), ...(f.others ?? []).map((o) => o.split('(')[0])]);
  assert.deepEqual(own.sort(), ['offer', 'state']);
  for (const op of ['create', 'connect', 'pause', 'resume', 'remove']) {
    const c = await x.call(w, 'connections', { service: 'Slack' }, op);
    assert.equal(c.isError, true, op);
  }
  await w.end();
  assert.equal(made(x), 0);
});
