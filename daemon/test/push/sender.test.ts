import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard, CallCard, FilesCard } from '@xinu/proto';
import type { CardContent } from '../../src/store/index.ts';
import { verify } from 'node:crypto';
import { putCard, question } from '../support/cards.ts';
import { ACCOUNT_KEY } from '../support/fake-push.ts';
import { type PushLab, pushLab } from '../support/push-lab.ts';
import { sample } from '../support/routes.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const HOUR = 3_600_000;
/** The phone has its app open, with its stream. */
async function listening({ phone, g }: PushLab): Promise<void> {
  await phone.sync();
  await phone.resume();
  await until(() => g.host.port('presence').connected(phone.id));
}
/** The owner has the answer of this run forgotten, and these. */
function forget(x: PushLab, run: string, more: string[] = []): void {
  const message = String(x.g.rows('SELECT id FROM messages WHERE run_id = ?', run)[0]?.['id']);
  x.forgets([...more, message]);
}
const approval = (expiresAt: number, summary = 'Send the letter to Ana'): CardContent => ({
  kind: 'approval',
  body: { ...sample<ApprovalCard>('ApprovalCard'), summary, expiresAt },
});

test('push: a question is told once, and in the clear only that something is there', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  const card = putCard(x.g, thread, question('Which hotel in Porto?'));
  const [said] = await x.told(1);
  assert.deepEqual(
    [said?.kind, said?.body, said?.cardId, said?.badge],
    ['question', 'Which hotel in Porto?', card, 1],
  );
  assert.equal(said?.url, `xinubot://thread/${thread}/card/${card}`);
  const [out] = x.apple.alerts;
  assert.ok(out !== undefined);
  assert.deepEqual(out.payload['aps'], {
    alert: { title: 'Xinu Bot', body: 'Open the app to see it' },
    ...{ 'mutable-content': 1, sound: 'default', 'interruption-level': 'time-sensitive' },
  });
  assert.doesNotMatch(JSON.stringify(out), /Porto|hotel/);
  assert.equal(out.headers['apns-collapse-id'], card);
  assert.equal(out.headers['apns-topic'], 'bot.xinu.test');
  assert.equal(out.headers['apns-priority'], '10');
  // The token of the account is right, and made by the owner's key.
  const [head = '', body = '', signature = ''] = String(out.headers.authorization)
    .replace('bearer ', '')
    .split('.');
  const isRight = verify(
    'sha256',
    Buffer.from(`${head}.${body}`),
    { key: ACCOUNT_KEY, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  );
  assert.ok(isRight);
  assert.deepEqual(JSON.parse(Buffer.from(body, 'base64url').toString()), {
    ...{ iss: 'TESTTEAM12', iat: Math.floor(x.g.clock.now() / 1000) },
  });
  await x.g.restart();
  await x.g.host.need('push');
  await x.calm();
  assert.equal(x.apple.alerts.length, 1);
  assert.doesNotMatch(x.g.f.lines.join('\n'), /Porto|token-of/);
});

test('push.files: only the first real choices after a Mac reconnects reach the closed phone', async (t) => {
  const x = await pushLab(t);
  const threadId = x.g.thread();
  const runId = x.run(threadId);
  const waiting: FilesCard = {
    findId: 'fpk_01JZ0000000000000000000001',
    request: 'garden',
    for: 'work',
    waits: true,
    candidates: [],
    more: 0,
    looked: [
      { label: 'Desk', mac: 'dev_01JZ0000000000000000000001', state: 'offline', found: 0, waiting: true },
    ],
  };
  const id = x.g.host.store.tx((tx) =>
    tx.putCard({
      threadId,
      runId,
      kind: 'files',
      createdBy: 'bot',
      labels: NO_LABELS,
      body: waiting,
      fallback: 'Waiting',
    }),
  );
  const update = (body: FilesCard) =>
    x.g.host.store.tx((tx) => tx.updateCard(id, { body, fallback: 'Search' }));
  update(waiting);
  await x.calm();
  assert.equal(x.apple.alerts.length, 0, 'no question while nothing can be chosen');
  const found: FilesCard = {
    ...waiting,
    looked: [{ label: 'Desk', state: 'searched', found: 1 }],
    candidates: [
      {
        id: '2-1',
        name: 'Garden.pdf',
        kind: 'pdf',
        changedAt: 1,
        size: 1,
        place: 'Desk',
        why: ['name'],
        versions: [],
      },
    ],
  };
  update(found);
  await x.calm();
  assert.equal(x.apple.alerts.length, 1, 'the choices reached the phone');
  const [notice] = await x.told(1);
  assert.deepEqual([notice?.kind, notice?.cardId, notice?.body], ['files', id, 'Which one is it?']);
  await x.phone.change('POST', `/cards/${id}/seen`);
  update(found);
  await x.calm();
  assert.equal(x.apple.alerts.length, 1, 'the same choices do not ring twice');
});

const call = (step: CallCard['step'], more: Partial<CallCard> = {}): CardContent => ({
  kind: 'call',
  body: { ...sample<CallCard>('CallCard'), business: 'Fennel Kitchen', step, ...more },
});

test('push: a call that waits for the owner is told at each step where it does, and a call that goes on tells nothing', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  const card = putCard(x.g, thread, call('number'));
  const shows = (c: CardContent): void => x.g.host.store.tx((tx) => tx.updateCard(card, { body: c.body }));
  await x.calm();
  assert.equal(x.apple.alerts.length, 0, 'the words of the owner may order it whole in this moment');
  await x.g.clock.advance(6000);
  const [first] = await x.told(1);
  assert.deepEqual([first?.kind, first?.cardId], ['call', card]);
  assert.match(first?.body ?? '', /Fennel Kitchen/);

  shows(call('code'));
  shows(call('sheet'));
  await x.g.clock.advance(6000);
  const said = await x.told(2);
  assert.match(said[1]?.title ?? '', /wants to call Fennel Kitchen/);
  shows(call('sheet', { problem: 'Something else.' }));
  await x.g.clock.advance(60_000);
  await x.calm();
  assert.equal(x.apple.alerts.length, 2, 'the same step is told once');

  // The owner has ordered this one whole, so it went before anybody had to be told.
  const own = putCard(x.g, thread, call('sheet'));
  x.g.host.store.tx((tx) => tx.updateCard(own, { body: call('checking').body }));
  for (const step of ['calling', 'over'] as const) putCard(x.g, thread, call(step));
  putCard(x.g, thread, call('calling', { way: 'in' }));
  await x.g.clock.advance(60_000);
  await x.calm();
  assert.equal(x.apple.alerts.length, 2);
});

test('push: it ends at the end of the card, and one whose end has passed is not sent', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  const end = x.g.clock.now() + 2 * HOUR;
  putCard(x.g, thread, approval(end));
  await x.told(1);
  assert.equal(x.apple.alerts[0]?.headers['apns-expiration'], String(end / 1000));
  putCard(x.g, thread, approval(x.g.clock.now() - 1));
  await x.calm();
  assert.equal(x.apple.alerts.length, 1);
});

/** Another device with the owner in front of it. */
async function there(x: PushLab, device: ScriptedDevice): Promise<void> {
  await device.sync();
  await device.resume();
  device.presence('active');
  await until(() => x.g.host.port('presence').active().length === 1);
}

test('PushHold: it waits 20 seconds while the owner is in front of another device', async (t) => {
  const x = await pushLab(t);
  const tablet = x.clients.device('phone');
  tablet.approve = null;
  await tablet.pair(x.g.host.port('pairing').begin().qr);
  await x.told(1);
  await there(x, tablet);
  const thread = x.g.thread();
  putCard(x.g, thread, question());
  await x.calm();
  await x.g.clock.advance(19_000);
  await x.calm();
  assert.equal(x.apple.alerts.length, 1, 'held');
  await x.g.clock.advance(1000);
  await x.told(2);
  // A device that cannot approve holds no approval back.
  putCard(x.g, thread, approval(x.g.clock.now() + HOUR));
  await x.told(3);
  tablet.drop();
  await until(() => x.g.host.port('presence').active().length === 0);
  await there(x, await x.add('mac'));
  await x.told(4);
  putCard(x.g, thread, approval(x.g.clock.now() + HOUR));
  await x.calm();
  assert.equal(x.apple.alerts.length, 4, 'held for the Mac, which can approve');
});

test('PushHold: what is seen or answered meanwhile is not sent', async (t) => {
  const x = await pushLab(t);
  const mac = await x.add('mac');
  await x.told(1);
  await there(x, mac);
  const thread = x.g.thread();
  const [seen, answered] = [putCard(x.g, thread, question('A?')), putCard(x.g, thread, question('B?'))];
  await mac.change('POST', `/cards/${seen}/seen`);
  await mac.answer(answered, { option: 'the red one' });
  await x.g.clock.advance(60_000);
  await x.calm();
  assert.equal(x.apple.alerts.length, 1);
  assert.deepEqual(
    x.g.rows(
      'SELECT state, reason FROM pushes WHERE subject IN (?, ?) ORDER BY reason',
      `card:${seen}`,
      `card:${answered}`,
    ),
    [
      { state: 'ended', reason: 'resolved' },
      { state: 'ended', reason: 'seen' },
    ],
  );
});

test('push: an answer on another device takes the notice away from a phone that is not there', async (t) => {
  const x = await pushLab(t);
  const cli = await x.add('cli');
  const thread = x.g.thread();
  const cards = [putCard(x.g, thread, question('A?')), putCard(x.g, thread, question('B?'))];
  const open = putCard(x.g, thread, question('C?'));
  await x.told(4);
  for (const id of cards) await cli.answer(id, { option: 'the red one' });
  await x.g.clock.advance(1000);
  await until(() => x.apple.quiet.length === 1);
  const [quiet] = x.apple.quiet;
  assert.ok(quiet !== undefined);
  assert.deepEqual(quiet.payload['aps'], { 'content-available': 1 });
  assert.equal(quiet.headers['apns-priority'], '5');
  const said = await x.open(quiet);
  // What still waits: the last question, and the one whose the command line is.
  assert.deepEqual([said.kind, said.ids, said.badge], ['withdraw', cards, 2]);
  // An open app hears it on its stream.
  await listening(x);
  await cli.answer(open, { option: 'the red one' });
  await x.g.clock.advance(1000);
  await x.calm();
  assert.equal(x.apple.quiet.length, 1);
});

test('push: a finished answer is told when the phone is not listening, and only that of the owner', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  const run = x.run(thread);
  x.ends(x.run(x.g.thread(), { parent: run }), 'of a helper');
  x.ends(x.run(x.g.thread(), { source: 'system' }), 'of the system');
  x.ends(x.run(x.g.thread(), { source: 'automation' }), undefined, 'nothing_to_do');
  x.ends(run, 'The train leaves at nine.');
  const [said] = await x.told(1);
  assert.deepEqual(
    [said?.kind, said?.body, said?.url],
    ['answer', 'The train leaves at nine.', `xinubot://thread/${thread}`],
  );
  assert.equal(x.apple.alerts[0]?.headers['apns-collapse-id'], thread);
  x.ends(x.run(thread, { source: 'automation' }), 'Your weekly plan is ready.');
  assert.deepEqual((await x.told(2))[1]?.kind, 'result');
  await listening(x);
  x.ends(x.run(thread), 'I heard it live.');
  await x.calm();
  await x.g.clock.advance(60_000);
  await x.calm();
  assert.equal(x.apple.alerts.length, 2);
});

test('push: of bots that work together the owner hears the news once, where they asked', async (t) => {
  const x = await pushLab(t);
  const [talk, other, away] = [x.g.thread(), x.g.thread(), x.g.thread({ space: 'personal' })];
  const bot = 'bot';
  const asked = x.run(talk);
  x.ends(asked, 'I gave it to Research.');
  await x.told(1);
  for (const link of ['consult', 'spawn', 'handoff'])
    x.ends(x.run(other, { source: bot, parent: asked, link }), `of a ${link}`);
  // The news of a child of that task goes on among the bots, too.
  const task = x.run(other, { source: bot, parent: asked, link: 'handoff' });
  x.ends(task, 'of the task');
  x.ends(x.run(other, { source: bot, parent: task, link: 'result' }), 'of the news below');
  const first = x.run(talk, { source: bot, parent: asked, link: 'report' });
  x.ends(first, 'Research has found it.');
  x.ends(x.run(talk, { source: bot, parent: first, link: 'result' }), 'And here is the rest.');
  // Nobody may tell of this one in the talk.
  x.ends(x.run(away, { source: bot, parent: asked, link: 'handoff', space: 'personal' }), 'It is booked.');
  const said = await x.told(4);
  assert.deepEqual(said.map((m) => [m.kind, m.body, m.url]).sort(), [
    ['answer', 'I gave it to Research.', `xinubot://thread/${talk}`],
    ['result', 'And here is the rest.', `xinubot://thread/${talk}`],
    ['result', 'It is booked.', `xinubot://thread/${away}`],
    ['result', 'Research has found it.', `xinubot://thread/${talk}`],
  ]);
  await x.g.clock.advance(60_000);
  await x.calm();
  assert.equal(x.apple.alerts.length, 4);
});

test('push: an answer to a phone whose stream turns out to be dead is told after all', async (t) => {
  const x = await pushLab(t);
  await listening(x);
  x.ends(x.run(x.g.thread()), 'Nobody was there.');
  await x.calm();
  assert.equal(x.apple.alerts.length, 0);
  x.phone.drop();
  await until(() => !x.g.host.port('presence').connected(x.phone.id));
  await x.g.clock.advance(60_000);
  assert.equal((await x.told(1))[0]?.body, 'Nobody was there.');
});

test('push: what was forgotten leaves the lock screen, and nothing else does', async (t) => {
  const x = await pushLab(t);
  const [thread, other] = [x.g.thread(), x.g.thread()];
  const card = putCard(x.g, thread, question('Forget me?'));
  const run = x.run(other);
  x.ends(run, 'Forget this too.');
  putCard(x.g, thread, question('Keep me?'));
  await x.told(3);
  forget(x, run, [card]);
  await x.g.clock.advance(1000);
  await until(() => x.apple.quiet.length === 1);
  const [quiet] = x.apple.quiet;
  assert.ok(quiet !== undefined);
  assert.deepEqual((await x.open(quiet)).ids?.sort(), [card, other].sort());
});

test('push: what was forgotten leaves the lock screen of a phone that counts as listening, too', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  const run = x.run(thread);
  x.ends(run, 'Forget this.');
  await x.told(1);
  await listening(x);
  forget(x, run);
  await x.g.clock.advance(1000);
  await until(() => x.apple.quiet.length === 1);
  const [quiet] = x.apple.quiet;
  assert.ok(quiet !== undefined);
  assert.deepEqual((await x.open(quiet)).ids, [thread]);
});

/** What each answer of a thread became, in the order they were given. */
const became = (x: PushLab, thread: string): unknown[] =>
  x.g.rows('SELECT state FROM pushes WHERE thread_id = ? ORDER BY rowid', thread).map((r) => r['state']);
/** One answer after the other: a thread has one run at a time. */
function answers(x: PushLab, thread: string, words: string): string {
  const run = x.run(thread);
  x.ends(run, words);
  return run;
}
/** Another device has read this thread through the answer of this run, and says so now. */
async function readThrough(x: PushLab, by: ScriptedDevice, thread: string, run: string): Promise<void> {
  const [row] = x.g.rows(
    "SELECT seq FROM events WHERE type = 'message.created' AND payload ->> '$.message.runId' = ?",
    run,
  );
  await by.putState(`read:${thread}`, { seq: Number(row?.['seq']) }, 0);
}

test('PushRead: a late mark through an older answer leaves the notice of a newer one', async (t) => {
  const x = await pushLab(t);
  const mac = await x.add('mac');
  await x.told(1);
  await there(x, mac);
  const thread = x.g.thread();
  const first = answers(x, thread, 'The first.');
  const second = answers(x, thread, 'The second.');
  await readThrough(x, mac, thread, first);
  assert.deepEqual(became(x, thread), ['ended', 'waiting']);
  await x.g.clock.advance(20_000);
  assert.equal((await x.told(2))[1]?.body, 'The second.');
  await readThrough(x, mac, thread, second);
  assert.deepEqual(became(x, thread), ['ended', 'taken_back']);
  await x.g.clock.advance(1000);
  await until(() => x.apple.quiet.length === 1);
});

test('PushRead: of two that went out the newer stays on the screen until it was read, too', async (t) => {
  const x = await pushLab(t);
  const mac = await x.add('mac');
  await x.told(1);
  const thread = x.g.thread();
  const wordless = x.run(x.g.thread());
  const first = answers(x, thread, 'The first.');
  await x.told(2);
  const second = answers(x, thread, 'The second.');
  await x.told(3);
  await readThrough(x, mac, thread, first);
  await x.g.clock.advance(1000);
  await x.calm();
  assert.deepEqual([became(x, thread), x.apple.quiet.length], [['taken_back', 'sent'], 0]);
  await readThrough(x, mac, thread, second);
  await x.g.clock.advance(1000);
  await until(() => x.apple.quiet.length === 1);
  // One that ended without words is covered by a mark that lies behind its end.
  const other = String(x.g.rows('SELECT thread_id FROM runs WHERE id = ?', wordless)[0]?.['thread_id']);
  const before = x.g.host.store.head().seq;
  x.ends(wordless, undefined, 'failed');
  await x.told(4);
  await mac.putState(`read:${other}`, { seq: before }, 0);
  assert.deepEqual(became(x, other), ['sent']);
  await mac.putState(`read:${other}`, { seq: before + 1 }, 0);
  assert.deepEqual(became(x, other), ['taken_back']);
});

test('PushRead: a newer answer that goes out in that second is not taken away with the older one', async (t) => {
  const x = await pushLab(t);
  const mac = await x.add('mac');
  await x.told(1);
  const thread = x.g.thread();
  const first = answers(x, thread, 'The first.');
  await x.told(2);
  await readThrough(x, mac, thread, first);
  const { promise, resolve } = Promise.withResolvers<void>();
  x.apple.next.push({ later: promise });
  answers(x, thread, 'The second.');
  await until(() => x.apple.alerts.length === 3);
  await x.g.clock.advance(1000);
  assert.equal(x.apple.quiet.length, 0, 'nobody knows yet which of the two is shown');
  resolve();
  await x.calm();
  await x.g.clock.advance(1000);
  await x.calm();
  assert.equal(x.apple.quiet.length, 0);
  assert.deepEqual(became(x, thread), ['taken_back', 'sent']);
});

/** The first answer of a talk is still on its way to Apple when a second one goes out and arrives. */
async function overtaken(x: PushLab, meanwhile: (run: string, thread: string) => unknown): Promise<string> {
  const thread = x.g.thread();
  const { promise, resolve } = Promise.withResolvers<void>();
  x.apple.next.push({ later: promise });
  const first = answers(x, thread, 'The first.');
  await until(() => x.apple.alerts.length === 1);
  await meanwhile(first, thread);
  answers(x, thread, 'The second.');
  await until(() => became(x, thread)[1] === 'sent');
  resolve();
  await x.calm();
  await x.g.clock.advance(1000);
  await x.calm();
  assert.deepEqual(became(x, thread), ['taken_back', 'sent']);
  return thread;
}

test('PushRead: an older answer that is read while it goes out does not take a newer one away', async (t) => {
  const x = await pushLab(t);
  const mac = await x.add('mac');
  await overtaken(x, (first, thread) => readThrough(x, mac, thread, first));
  assert.equal(x.apple.quiet.length, 0);
});

test('push: words that are forgotten while they go out are taken away, also after a newer answer', async (t) => {
  const x = await pushLab(t);
  const thread = await overtaken(x, (first) => forget(x, first));
  const [quiet, ...more] = x.apple.quiet;
  assert.ok(quiet !== undefined && more.length === 0);
  assert.deepEqual((await x.open(quiet)).ids, [thread]);
});

test('push: an older answer that Apple did not take does not come after a newer one', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  x.apple.next.push({ status: 503, reason: 'ServiceUnavailable' });
  answers(x, thread, 'The first.');
  await x.told(1);
  assert.deepEqual(became(x, thread), ['waiting']);
  answers(x, thread, 'The second.');
  await x.told(2);
  await x.g.clock.advance(60_000);
  await x.calm();
  assert.equal(x.apple.alerts.length, 2);
  assert.deepEqual(x.g.rows('SELECT state, reason FROM pushes ORDER BY rowid'), [
    { state: 'ended', reason: 'replaced' },
    { state: 'sent', reason: null },
  ]);
});

test('push: more than forty that end together are all taken away', async (t) => {
  const x = await pushLab(t);
  const cli = await x.add('cli');
  const thread = x.g.thread();
  const cards = Array.from({ length: 41 }, (_, i) => putCard(x.g, thread, question(`${String(i)}?`)));
  await x.told(42);
  x.forgets(cards);
  await x.g.clock.advance(1000);
  await until(() => x.apple.quiet.length === 2);
  const ids = (await Promise.all(x.apple.quiet.map((p) => x.open(p)))).flatMap((said) => said.ids ?? []);
  assert.deepEqual(ids.sort(), [...cards].sort());
  assert.ok(!ids.includes(cli.id));
});

test('push: a thread that is private to another device is not told here', async (t) => {
  const x = await pushLab(t);
  const cli = await x.add('cli');
  await x.told(1);
  putCard(x.g, x.g.thread({ privateTo: cli.id }), question());
  await x.calm();
  assert.equal(x.apple.alerts.length, 1);
});

test('push: a new device is told to the others, and a removed one too', async (t) => {
  const x = await pushLab(t);
  const second = await x.add('phone');
  await x.register(second);
  const [joined] = await x.told(1);
  assert.match(joined?.body ?? '', /can now use Xinu Bot. If this was not you/);
  assert.equal(joined?.url, `xinubot://device/${second.id}`);
  assert.equal(x.apple.alerts[0]?.token, `token-of-${x.phone.id}`);
  await x.phone.change('POST', `/devices/${second.id}/revoke`);
  const said = await x.told(2);
  assert.match(said[1]?.body ?? '', /was removed/);
  assert.deepEqual(x.g.rows('SELECT device_id FROM push_tokens'), [{ device_id: x.phone.id }]);
});

test('push: however long the words are, the whole fits what Apple takes', async (t) => {
  const x = await pushLab(t);
  putCard(x.g, x.g.thread(), approval(x.g.clock.now() + HOUR, '🙂 ünïcode '.repeat(2000)));
  const [said] = await x.told(1);
  assert.ok(Buffer.byteLength(JSON.stringify(x.apple.alerts[0]?.payload)) <= 4096);
  assert.match(said?.body ?? '', /…$/);
});

test('push: a notice of the system speaks only when the owner has to know', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  const notice = (code: string): CardContent => ({
    kind: 'notice',
    body: { code, text: `about ${code}`, actions: ['ack'] },
  });
  for (const code of ['date_near', 'vault_saved', 'audit_broken', 'budget_reached'])
    putCard(x.g, thread, notice(code));
  const said = await x.told(2);
  assert.deepEqual(said.map((s) => s.body).sort(), ['about audit_broken', 'about budget_reached']);
});
