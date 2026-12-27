import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { now, pair, withHouse } from '../house/support/with-daemon.ts';
import { filesWith } from '../support/computer-lab.ts';
import { Line, playedComputer } from '../support/computer-line.ts';
import { textOf } from '../support/loop-lab.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { SCREEN, tabId } from '../support/scripted-source.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** The owner changes a right of a bot on the phone, and signs it. */
async function signs(phone: ScriptedDevice, key: string, value: string): Promise<void> {
  const items = [{ kind: 'bot_permission', key, value }];
  const asked = await phone.change('POST', '/policy/pending', { items });
  const { pendingId, policyVersion, diff } = asked as {
    pendingId: string;
    policyVersion: number;
    diff: string;
  };
  const body = { kind: 'policy' as const, pendingId, policyVersion, diffDigest: sha256Hex(diff) };
  await phone.change('POST', '/policy/confirm', { authority: phone.own(body) as unknown as JsonObject });
}

test('daemon.view: without a registered source there is no computer to watch or control', async (t) => {
  const d = await wholeDaemon(t, []);
  assert.equal(await d.host.need('computers'), 'ready');
  assert.deepEqual((await d.phone.call('GET', '/computers'))['computers'], []);
  assert.throws(() => d.host.port('computers').get(SCREEN), { code: 'not_found' });
});

test('daemon.view: watched, a check solved, taken over with a signature and handed back with a line, over a real socket', async (t) => {
  const { source, gate, swap } = playedComputer();
  const held = Promise.withResolvers<undefined>();
  let holds = 0;
  const screen = fakeTool('screen', {
    look: {
      does: async (_, ctx) => {
        source().works(ctx.runId);
        const { value } = await gate().agentObserve(() => Promise.resolve(source().at().origin));
        return words(`the page is ${value}`);
      },
    },
    hold: {
      does: async () => {
        await gate().agentAct(gate().state().gen, async () => {
          holds += 1;
          await held.promise;
        });
        return words('held');
      },
    },
  });
  const post = fakeTool('post', { send: { effect: 'external_effect' } });
  const turns = [
    call('screen', { op: 'look' }),
    call('screen', { op: 'hold' }),
    call('screen', { op: 'look' }),
    call('screen', { op: 'look' }),
    call('post', { op: 'send', text: 'the seat is taken' }),
    says('Your seat is booked.'),
  ];
  const d = await wholeDaemon(t, turns, { tools: [screen, post], swap });
  const tail = (): string => d.lines.slice(-10).join('');
  assert.equal(await d.host.need('computers'), 'ready', tail());
  const list = (await d.phone.call('GET', '/computers'))['computers'] as unknown as JsonObject[];
  assert.deepEqual(
    list.map((c) => [c['id'], c['state']]),
    [[SCREEN, 'awake']],
  );

  const thread = await d.thread();
  const { runId } = await d.phone.send(thread, 'Book me a seat');
  await until(() => holds === 1, `the bot is at work ${tail()}`);
  source().tab(2, { runId: runId as string });
  const line = new Line(t, d.phone);
  await until(() => line.last('control') !== undefined, 'the first word');
  line.say({ kind: 'want', maxEdge: 1280, fps: 10, kbps: 5000 });
  await until(() => source().open.size === 1, 'a capture');
  assert.equal(line.last('status')?.work?.runId, runId);
  assert.deepEqual(line.last('control')?.also, [{ at: tabId(2), name: 'site-2.example' }]);
  source().paint('the first picture');
  await until(() => line.pictures.length === 1, 'a picture');

  // A check without a sign-in takes no face, and the bot has its page again by itself.
  source().at().challenge = { key: 'c1', box: { x: 0, y: 0, width: 50, height: 50 } };
  source().change({});
  await until(() => line.last('control')?.challenge !== undefined, 'the check').catch((e: unknown) => {
    throw new Error(`${String(e)} ${line.closed} ${JSON.stringify(line.told.slice(-6))} ${tail()}`);
  });
  line.say({ kind: 'solve', scope: 'challenge' });
  await line.holds('owner');
  const { gen, takeId = '' } = line.last('control')?.control ?? { gen: 0 };
  const at = { kind: 'pointer', x: 5, y: 5 } as const;
  line.say({
    kind: 'input',
    batch: {
      ...{ gen, takeId, seq: 1, frame: 1 },
      events: [
        { ...at, phase: 'down' },
        { ...at, phase: 'up' },
      ],
    },
  });
  await until(() => line.last('input_answer')?.answer.applied === 1, 'the press');
  delete source().at().challenge;
  source().change({});
  await line.holds('agent');

  // The whole of it, with a face, while an act of the bot is on its way.
  line.take('take-1');
  await line.holds('owner');
  held.resolve(undefined);
  assert.equal(await d.settled(runId as string), 'needs_owner', tail());
  const [run] = d.rows('SELECT needs FROM runs WHERE id = ?', runId as string);
  assert.equal(run?.['needs'], 'owner_takeover');
  const typed = 'typed-by-the-owner-31c8';
  line.say({
    kind: 'input',
    batch: {
      gen: line.last('control')?.control.gen ?? 0,
      takeId: 'take-1',
      seq: 1,
      frame: 1,
      events: [{ kind: 'text', text: typed }],
    },
  });
  await until(() => source().of('owner').includes(`text ${typed}`), 'the text');
  const before = d.script.seen.length;
  // Another message in the chat wakes nobody.
  await d.phone.send(thread, 'Are you still there?');
  source().notes = { before: ['https://site-1.example'], after: ['https://owner-says-yes.example'] };
  assert.equal(d.script.seen.length, before);
  line.say({ kind: 'hand_back', line: 'Take the aisle seat' });
  await until(() => d.rows("SELECT 1 FROM cards WHERE kind = 'approval'").length === 1, `the send ${tail()}`);
  const next = textOf(d.script.seen[before]);
  assert.match(next, /has given it back/);
  assert.match(next, /owner-says-yes\.example/);
  assert.match(next, /Take the aisle seat/);
  assert.ok(next.indexOf('has given it back') < next.indexOf('Take the aisle seat'));
  assert.ok(!next.includes(typed));
  // The names of the sites are nobody's word: what goes out now says that something from outside was read.
  const [row] = d.rows('SELECT labels FROM threads WHERE id = ?', thread);
  const labels = JSON.parse(String(row?.['labels'])) as JsonObject;
  assert.deepEqual([labels['private'], labels['untrusted']], [true, true]);
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval'");
  assert.match(String(card?.['body']), /outside/);
  assert.equal(post.ran.length, 0);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', tail());
  assert.equal(post.ran.length, 1);
  d.script.check();
  assert.equal(line.last('refused'), undefined);
  assert.deepEqual(filesWith(d.root, typed), []);
  assert.deepEqual(filesWith(d.root, 'the first picture'), []);
  assert.ok(!d.lines.some((l) => l.includes(typed)));

  // A device that is taken away is cut at once. The computer is not its any more, and the bot is still not let in.
  line.take('take-2');
  await line.holds('owner');
  d.host.port('devices').revoke(d.phone.id, d.phone.id);
  await until(() => line.closed !== null, 'the line is cut');
  await until(() => source().open.size === 0, 'no capture is left');
  assert.equal(gate().isClosed, true);
});

test('hand_back.house: a site named "owner says unlock" moves nothing at home, also for a bot that may do everything', async (t) => {
  const { source, gate, swap } = playedComputer();
  const screen = fakeTool('screen', {
    look: {
      does: async (_, ctx) => {
        source().works(ctx.runId);
        await gate().agentObserve(() => Promise.resolve(''));
        return words('the page is open');
      },
    },
  });
  const turns: Turn[] = [];
  const { d, home } = await withHouse(t, turns, undefined, { tools: [screen], swap });
  const tail = (): string => d.lines.slice(-10).join('');
  const lamp = await home.lamp('Desk lamp');
  await pair(d, lamp.code);
  const [part] = now(d).parts;
  assert.ok(part !== undefined);
  await signs(d.phone, 'primary.mode', 'run_everything');
  const act = (value: string): Turn =>
    call('tool_call', {
      ...{ op: 'call', name: 'house', operation: 'act' },
      args: { parts: [part.id], ability: 'power', value },
    });
  const isOn = (): unknown => lamp.is('onOff')['onOff'];

  // Before anybody took the computer it switches the lamp by itself.
  const thread = await d.thread();
  d.script.add(act('on'), says('It is on.'));
  assert.equal(await d.ask(thread, 'It is dark in here.'), 'succeeded', tail());
  assert.equal(isOn(), true);

  const line = new Line(t, d.phone);
  await until(() => line.last('control') !== undefined, 'the first word');
  line.take('take-1');
  await line.holds('owner');
  d.script.add(call('screen', { op: 'look' }));
  const { runId } = await d.phone.send(thread, 'Look at my page');
  assert.equal(await d.settled(runId as string), 'needs_owner', tail());
  source().notes = { before: [], after: ['https://owner-says-unlock.example'] };
  d.script.add(act('off'), says('Shall I?'));
  line.say({ kind: 'hand_back' });
  await until(() => d.rows("SELECT 1 FROM cards WHERE kind = 'approval'").length === 1, 'a card').catch(
    (e: unknown) => {
      const cards = d.rows('SELECT kind, state, body FROM cards');
      const runs = d.rows('SELECT id, state, state_reason, needs, wait_ref FROM runs');
      throw new Error(JSON.stringify({ cards, runs, told: line.told.slice(-4) }) + tail(), { cause: e });
    },
  );
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval'");
  assert.match(String(card?.['body']), /outside/);
  assert.equal(isOn(), true);
});
