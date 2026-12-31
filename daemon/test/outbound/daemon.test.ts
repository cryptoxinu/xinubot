import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { CardRecord, DraftCard, JsonObject, PrepareAnswer } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { DaemonModule } from '../../src/host.ts';
import { FixtureChannel } from '../fakes/fixture-channel.ts';
import { serviceAt, startService } from '../support/counting-service.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { withChannels } from '../support/voices-with-channels.ts';
import { Refused } from '../support/scripted-client.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const NORA = '+12125550101';
const WROTE = 'late tonight, there by eight';
const CHANNELS = ['--import', join(import.meta.dirname, '..', 'support', 'channels-in-daemon.ts')].join(' ');

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const textOf = (seen: Seen): string =>
  [...seen.head.map((h) => h.body), ...seen.blocks.map((b) => b.text ?? b.body)].join('\n');
/** The bot drafts a text to Nora once for each word of the owner, and the writer writes always the same. */
function answers(seen: Seen): Turn {
  if (/^BRIEF /m.test(textOf(seen))) return says(JSON.stringify({ text: WROTE, missing: [] }));
  if (seen.blocks.at(-1)?.type === 'tool_result') return says('It is on the card.');
  const args = { op: 'draft', channel: 'text', recipients: [{ handle: NORA }], brief: WROTE };
  return { events: [{ tool_call: { name: 'draft_message', args } }, { stop: 'tool_calls' }] };
}

type Service = ReturnType<typeof serviceAt>;
type Shown = DraftCard & { cardId: string; cardState: string };
const shown = (d: WholeDaemon, where: string, value: string): Shown => {
  const sql = `SELECT id, state, body FROM cards WHERE kind = 'draft' AND ${where} ORDER BY id DESC LIMIT 1`;
  const [row] = d.rows(sql, value);
  assert.ok(row !== undefined, d.lines.slice(-8).join(''));
  const body = JSON.parse(String(row['body'])) as DraftCard;
  return { ...body, cardId: String(row['id']), cardState: String(row['state']) };
};
/** As the phone has it. A daemon in a process of its own holds the data, and nobody else can read them meanwhile. */
const onPhone = async (
  d: WholeDaemon,
  cardId: string,
  what: string,
  fits: (s: Shown) => boolean,
): Promise<Shown> => {
  for (const end = performance.now() + 90_000; performance.now() < end; await wait(50)) {
    await d.phone.sync();
    const [card] = (d.phone.applied() as unknown as { payload: { card?: CardRecord } }[])
      .flatMap(({ payload: { card } }) => (card?.kind === 'draft' && card.id === cardId ? [card] : []))
      .slice(-1);
    if (card === undefined) continue;
    const now: Shown = { ...card.body, cardId, cardState: card.state };
    if (fits(now)) return now;
  }
  return assert.fail(`the phone never showed ${what}`);
};
const draft = async (d: WholeDaemon): Promise<Shown> => {
  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const { id } = thread as { id: string };
  assert.equal(await d.ask(id, 'Text Nora that I am late tonight.'), 'succeeded', d.lines.slice(-8).join(''));
  return shown(d, 'thread_id = ?', id);
};
/** One tap on "Send": the phone prepares, looks that it is what its editor holds, and signs that. */
const send = async (d: WholeDaemon, s: Shown, text: string): Promise<PrepareAnswer> => {
  const { rev, target } = s;
  const p = (await d.phone.change('POST', `/drafts/${s.draftId}/prepare`, {
    ...{ rev, text, target: target as unknown as JsonObject },
  })) as unknown as PrepareAnswer;
  await d.approve({ ...p, digestInput: canonicalJson({ ...p.content }) } as unknown as Parameters<
    WholeDaemon['approve']
  >[0]);
  return p;
};

async function begin(t: TestContext): Promise<{ d: WholeDaemon; service: Service; port: string }> {
  const port = await startService(t);
  const service = serviceAt(port, 'sends');
  const channel = new FixtureChannel();
  channel.service = service;
  const d = await wholeDaemon(t, answers, {
    swap: (m: DaemonModule) => (m.name === 'voices' ? withChannels(m, channel) : m),
    spaces: ['personal', 'work'],
    // The channels here are made up, so the mail and the Slack that ship stay away.
    without: ['mail', 'slack', 'apple-messages'],
  });
  d.store.tx((tx) => FixtureChannel.connect(tx, 'work', 'sam@work.example'));
  assert.equal(await d.host.need('outbound'), 'ready', d.lines.slice(-8).join(''));
  return { d, service, port };
}

test('daemon.outbound: one word changed, one tap, and it goes once; undone it does not; killed on its way it is asked about', async (t) => {
  const { d, service, port } = await begin(t);

  const first = await draft(d);
  assert.equal(first.text, 'Hi,\nLate tonight, there by eight\nThanks', 'in the voice of the space');
  const changed = 'late tonight, there by nine';
  await send(d, first, changed);
  const now = (): Shown => shown(d, 'id = ?', first.cardId);
  assert.deepEqual([now().text, now().state, typeof now().undoUntil], [changed, 'prepared', 'number']);
  assert.deepEqual(await service.done(), []);
  await d.waited(10_500);
  await until('it has gone', () => now().state === 'sent');
  assert.deepEqual(
    (await service.done()).map((s) => s.text),
    [changed],
  );
  assert.equal(now().cardState, 'resolved');

  const second = await draft(d);
  const p = await send(d, second, 'forget the first one');
  await d.phone.answer(second.cardId, { action: 'undo', actionId: p.actionId });
  // Under a minute in all, as the daemon in a process of its own has the clock of the computer.
  await d.waited(12_000);
  assert.equal(shown(d, 'id = ?', second.cardId).state, 'open');
  assert.equal((await service.done()).length, 1);

  // Killed when the service has it and the receipt is not written. Nobody can look there afterwards.
  await service.setLook(false);
  const third = await draft(d);
  const env = { NODE_OPTIONS: CHANNELS, XINU_TEST_SERVICE: port };
  await d.phone.snapshot();
  const running = await d.asProcess({ ...env, XINU_FAULT: 'after_effect_call:1' });
  const q = await send(d, third, 'by the side door');
  assert.equal((await running.ended).signal, 'SIGKILL');
  assert.deepEqual(
    (await service.done()).map((s) => s.text),
    [changed, 'by the side door'],
  );

  await d.asProcess(env);
  const asks = await onPhone(d, third.cardId, 'that the start has looked at it', (s) => 'settles' in s);
  assert.deepEqual([asks.state, asks.settles], ['sending', { actionId: q.actionId }]);
  assert.equal((await service.done()).length, 2, 'and nothing sent it again');
  // "It went", signed on the phone.
  await d.phone.change('POST', `/actions/${q.actionId}/resolve`, {
    authority: d.phone.own({
      kind: 'resolve',
      actionId: q.actionId,
      outcome: 'confirmed',
    }) as unknown as JsonObject,
  });
  const over = await onPhone(d, third.cardId, 'that it is over', (s) => s.cardState !== 'open');
  assert.deepEqual([over.state, over.cardState], ['sent', 'resolved']);
  assert.equal((await service.done()).length, 2);
});

test('daemon.handoff: the words come once more when the answer was lost, never from what is kept of it, and end with it', async (t) => {
  const { d, service, port } = await begin(t);
  const s = await draft(d);
  const now = (): Shown => shown(d, 'id = ?', s.cardId);
  const tap = (): Promise<JsonObject> =>
    d.phone.answer(s.cardId, { action: 'handoff', rev: s.rev }, 'open-in-messages');
  const given = await tap();
  assert.deepEqual([given['participants'], given['text']], [[NORA], s.text]);
  assert.deepEqual([now().state, now().handoff?.state], ['handed_off', 'open']);
  const [kept] = d.rows("SELECT response FROM client_ops WHERE client_op_id = 'open-in-messages'");
  assert.ok(kept !== undefined);
  assert.ok(!String(kept['response']).includes('by eight'), 'the operation keeps only where they are');

  // The answer was lost, and the daemon is another one by now.
  await d.phone.snapshot();
  await d.asProcess({ NODE_OPTIONS: CHANNELS, XINU_TEST_SERVICE: port });
  assert.deepEqual(await tap(), given);
  await d.phone.answer(s.cardId, { action: 'reported_sent', handoffId: given['id'] as string });
  const over = await onPhone(d, s.cardId, 'that it is over', (c) => c.cardState !== 'open');
  assert.deepEqual([over.state, over.cardState], ['sent', 'resolved']);
  await assert.rejects(tap(), (e) => e instanceof Refused && e.code === 'not_found');
  assert.deepEqual(await service.done(), [], 'nothing of ours has sent it');
  const page = await d.phone.call('GET', '/errands?sent=all');
  const rows = page['sent'] as JsonObject[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.['result'], 'You said it went');
  assert.equal(rows[0]?.['recipient'], NORA);
});

test('sent: the exact draft, receiver, authority, undo and result share one row', async (t) => {
  const { d } = await begin(t);
  const first = await draft(d);
  const sent = async (scope: string) =>
    (await d.phone.call('GET', '/errands?sent=all&space=' + scope))['sent'] as JsonObject[];
  assert.deepEqual(await sent('work'), []);
  const act = await send(d, first, 'I will be there by nine.');
  const [pending] = await sent('work');
  assert.equal(pending?.['id'], act.actionId);
  assert.equal(pending?.['recipient'], NORA);
  assert.ok(typeof pending?.['what'] === 'string');
  assert.match(pending['what'], /by nine/);
  assert.equal(typeof pending?.['undoUntil'], 'number');
  assert.deepEqual(await sent('personal'), []);
  await d.waited(10500);
  await until('sent', () => shown(d, 'id = ?', first.cardId).state === 'sent');
  const rows = await sent('work');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.['undoUntil'], undefined);
  assert.equal(rows[0]?.['authority'], 'You approved it');
  assert.ok(rows[0]?.['receipt']);
  assert.deepEqual((await d.phone.call('GET', '/errands?sent=all&q=unrelated'))['sent'], []);
  assert.ok(typeof rows[0]?.['at'] === 'number');
  const older = '/errands?sent=all&cursor=' + act.actionId + '&before=' + String(rows[0]['at']);
  assert.deepEqual((await d.phone.call('GET', older))['sent'], []);
});
