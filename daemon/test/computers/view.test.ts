import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { SILENT_MS } from '../../src/computers/control.ts';
import { NEXT, plainLine } from '../../src/computers/status.ts';
import { PICTURE_BYTES, STEPS } from '../../src/computers/steps.ts';
import { MOST, SMALL, WINDOW } from '../../src/computers/stream.ts';
import { atWork, rest } from '../support/engine-start.ts';
import { type ComputerLab, type Eye, computerLab, press, typed } from '../support/computer-lab.ts';
import { settle } from '../support/fake-clock.ts';
import { SCREEN, tabId } from '../support/scripted-source.ts';
import { NO_LABELS } from '../support/temp-store.ts';

async function begin(t: TestContext): Promise<{ lab: ComputerLab; phone: Eye; runId: string }> {
  const lab = await computerLab(t);
  const { run } = await atWork(lab.x);
  lab.source.works(run.id);
  return { lab, phone: lab.device(), runId: run.id };
}

test('view.hello: what a device is told first, and that nothing of it is another one`s', async (t) => {
  const { lab, phone, runId } = await begin(t);
  const { info, viewers } = phone.last('hello');
  assert.deepEqual([info.id, info.state, info.work?.runId, viewers], [SCREEN, 'awake', runId, 0]);
  assert.equal(info.work?.task, 'A thread');
  assert.equal(phone.holder, 'agent');
  for (const kind of ['cli', 'node'] as const) {
    const eye = lab.device({ kind });
    assert.deepEqual([eye.told, eye.closed], [[], 1008]);
  }
  const lost = lab.device({ at: 'cmp_nowhere' });
  assert.deepEqual([lost.last('closed').reason, lost.closed], ['gone', 1008]);
  for (const words of ['', 'no json', '{}', '{"kind":"want"}', '{"kind":"beat","more":1}']) {
    phone.say(words);
    assert.equal(phone.refusal(), 'invalid_argument', words);
  }
});

test('tab.asked: a card opens its own tab, and a change of tab changes nobody`s control', async (t) => {
  const { lab, phone, runId } = await begin(t);
  const { source } = lab;
  source.tab(2, { runId });
  source.tab(3, { runId: 'run_of_another' });
  source.change({});
  const { gen } = lab;
  await phone.look();
  assert.deepEqual(phone.last('control').also, [{ at: tabId(2), name: 'site-2.example' }]);
  source.paint('tab one');
  source.paint('tab two', { at: tabId(2) });
  await settle();
  assert.deepEqual(phone.bytes, ['tab one']);
  await phone.look({ at: tabId(2) });
  assert.deepEqual(phone.last('control').also, [{ at: tabId(1), name: 'site-1.example' }]);
  source.paint('tab two', { at: tabId(2) });
  source.paint('tab one');
  await lab.clock.advance(200);
  assert.deepEqual(phone.bytes, ['tab one', 'tab two']);
  assert.ok(phone.last('frame').meta.key, 'the first of another tab is a whole picture');
  // A tab that is no tab of this computer: it goes on with the one before.
  await phone.look({ at: tabId(77) });
  assert.equal(phone.refusal(), 'not_found');
  source.paint('tab two again', { at: tabId(2) });
  await lab.clock.advance(200);
  assert.equal(phone.bytes.at(-1), 'tab two again');
  assert.equal(source.open.size, 1);
  assert.equal(lab.gen, gen);
});

test('stream.idle_zero: without a viewer nothing is captured, and no timer runs', async (t) => {
  const { lab, phone } = await begin(t);
  const { source, clock } = lab;
  const idle = clock.waiting;
  await phone.ask({ kind: 'beat' });
  assert.equal(source.subscribed, 0, 'a line alone looks at nothing');
  await phone.look();
  assert.equal(source.open.size, 1);
  await phone.ask({ kind: 'background' });
  assert.equal(source.open.size, 0);
  assert.equal(source.paint(), 0);
  await phone.look();
  await phone.drop();
  assert.equal(source.open.size, 0);
  assert.equal(clock.waiting, idle - 1, 'only the beat of its line had been there');
  await clock.advance(10 * 60_000);
  assert.deepEqual([source.painted, source.open.size], [0, 0]);
});

test('stream.still: a page that does not move sends nothing, and its line stays', async (t) => {
  const { lab, phone } = await begin(t);
  await phone.look();
  lab.source.paint('the page');
  await settle();
  for (let i = 0; i < 120; i++) {
    await lab.clock.advance(5000);
    phone.say({ kind: 'beat' });
  }
  assert.deepEqual([phone.bytes.length, phone.closed], [1, null]);
  assert.ok(phone.all('beat').length > 100);
  await lab.clock.advance(SILENT_MS);
  assert.deepEqual([phone.last('closed').reason, phone.closed], ['silent', 1000]);
  assert.equal(lab.source.open.size, 0);
});

test('stream.queues: one that does not keep up gets the newest picture, and holds up nobody', async (t) => {
  const { lab, phone } = await begin(t);
  const { source, clock } = lab;
  const eyes = [phone, lab.device(), lab.device({ kind: 'mac' })];
  for (const e of eyes) await e.look();
  assert.equal(source.open.size, 1, 'one capture for all');
  const slow = eyes[2] as Eye;
  slow.sees = false;
  for (let i = 0; i < 50; i++) {
    source.paint(`picture ${i}`);
    await clock.advance(100);
    for (const e of eyes) e.say({ kind: 'beat' });
  }
  assert.ok(eyes.slice(0, 2).every((e) => e.bytes.length === 50));
  assert.deepEqual(slow.bytes, ['picture 0', 'picture 1'].slice(0, WINDOW));
  assert.equal(slow.last('mode').mode, 'stills');
  // What waits for it is the newest one, and those between are gone.
  await slow.ask({ kind: 'seen', n: slow.last('frame').meta.n });
  await clock.advance(1000);
  assert.equal(slow.bytes.at(-1), 'picture 49');
  assert.equal(slow.bytes.length, WINDOW + 1);
  slow.sees = true;
  await slow.ask({ kind: 'seen', n: slow.last('frame').meta.n });
  for (let i = 0; i < 8; i++) {
    source.paint(`later ${i}`);
    await clock.advance(1000);
    for (const e of eyes) e.say({ kind: 'beat' });
  }
  assert.equal(slow.last('mode').mode, 'live');
});

test('stream.rate: never more a second than the app can show or the daemon lets out', async (t) => {
  const { lab, phone } = await begin(t);
  const { source, clock } = lab;
  await phone.look({ maxEdge: 4096, fps: 60, kbps: 100_000 });
  assert.deepEqual([...source.open][0]?.want, { ...MOST });
  for (let i = 0; i < 100; i++) {
    source.paint(`${i}`);
    await clock.advance(10);
  }
  assert.ok(
    phone.bytes.length <= MOST.fps + 1 && phone.bytes.length >= MOST.fps - 2,
    `${phone.bytes.length}`,
  );
  // A narrow line: 50 kbit/s are 6 KB a second.
  await phone.look({ fps: 10, kbps: 50 });
  phone.bytes.length = 0;
  for (let i = 0; i < 100; i++) {
    source.paint(new Uint8Array(3000));
    await clock.advance(100);
    phone.say({ kind: 'beat' });
  }
  const sum = phone.bytes.length * 3000;
  assert.ok(sum <= 10 * 6250 + 6250 && sum >= 8 * 6250, `${sum}`);
});

test('viewers: three at most, small ones too, and a row of the list gets one picture in ten seconds', async (t) => {
  const { lab, phone } = await begin(t);
  const { source, clock } = lab;
  const list = lab.device();
  await list.look({ small: true, maxEdge: 4096, fps: 60, kbps: 100_000 });
  assert.deepEqual([...source.open][0]?.want, { ...SMALL });
  await phone.look();
  await lab.device().look();
  const fourth = lab.device();
  await fourth.look();
  assert.deepEqual([fourth.last('closed').reason, fourth.closed], ['viewers', 1000]);
  source.paint('secret', { sensitive: true });
  await settle();
  assert.deepEqual([phone.bytes, list.bytes], [['secret'], []], 'no small picture of a page with a secret');
  for (let i = 0; i < 25; i++) {
    source.paint(`p${i}`);
    await clock.advance(1000);
    for (const e of [phone, list]) e.say({ kind: 'beat' });
  }
  assert.equal(list.bytes.length, 3);
  await list.look({ maxEdge: 1000 });
  assert.equal(list.refusal(), 'invalid_argument');
  await phone.ask({ kind: 'background' });
  await lab.device().look();
  assert.equal(source.open.size, 2, 'a place is free again');
});

test('tab.wake: a closed tab is refused and the same viewer can ask for the front tab', async (t) => {
  const { lab, phone, runId } = await begin(t);
  const { source, computers } = lab;
  source.tab(2, { runId });
  await phone.look({ at: tabId(2) });
  source.works(null);
  await computers.stop(SCREEN);
  source.tabs = source.tabs.filter((tab) => tab.at !== tabId(2));
  await computers.start(SCREEN);
  assert.equal(phone.last('refused').what, 'want');
  assert.equal(phone.refusal(), 'not_found');
  assert.equal(phone.last('status').state, 'awake');
  await phone.look();
  source.paint('front');
  assert.deepEqual(phone.bytes, ['front']);
  assert.ok(phone.last('frame').meta.key);
});

test('view.asleep: nobody sees a computer that sleeps, and its line stays', async (t) => {
  const { lab, phone } = await begin(t);
  const { source, computers, computer } = lab;
  await phone.look();
  await assert.rejects(computers.stop(SCREEN), { code: 'conflict' });
  source.works(null);
  await computers.stop(SCREEN);
  assert.deepEqual([phone.last('status').state, source.open.size], ['asleep', 0]);
  await phone.take();
  assert.equal(phone.refusal(), 'conflict');
  await computers.start(SCREEN);
  assert.deepEqual([phone.last('status').state, source.open.size], ['awake', 1]);
  const states = lab.x.events('computer.changed').map((e) => e['state']);
  assert.ok(states.includes('asleep') && states.at(-1) === 'awake');
  // It begins anew while the owner has it: that take is over, and the bot is still not let in.
  await phone.take();
  await assert.rejects(computers.stop(SCREEN), { code: 'conflict' });
  source.change({ state: 'starting', startsWithinMs: 9000 });
  assert.deepEqual([phone.holder, computer.gate.isClosed], ['none', true]);
  assert.equal(phone.last('status').startsWithinMs, 9000);
  source.change({ state: 'unavailable', reason: 'unreachable' });
  assert.equal(phone.last('status').reason, 'unreachable');
  await assert.rejects(computers.start(SCREEN), { code: 'unreachable' });
  // Nothing of the owner's can be there any more, so it goes back without a question.
  source.left = ['filled_field'];
  assert.equal(await phone.back(), null);
  assert.equal(computer.gate.isClosed, false);
  source.infos.clear();
  computer.tell();
  assert.deepEqual([phone.last('closed').reason, phone.closed], ['gone', 1000]);
});

test('blind: nothing of the owner`s time is anywhere, and the bot sees none of it', async (t) => {
  const { lab, phone, runId } = await begin(t);
  const { source, computer } = lab;
  const canary = 'PASSWORT-canary-9f2c';
  await phone.look();
  await phone.take();
  source.at().origin = 'https://canary-place-77.example';
  source.picture = () => Promise.resolve(Buffer.from(canary));
  await phone.input(typed(canary), ...press(4, 4));
  source.paint(canary);
  await settle();
  assert.ok(phone.bytes.includes(canary), 'the owner sees it');
  computer.progress(runId, 'screen', `Reading ${canary}`);
  await phone.ask({ kind: 'steps_get' });
  assert.deepEqual(phone.last('steps').steps, []);
  // Neither while the owner has it nor when nobody has it.
  for (const how of ['owner', 'none'] as const) {
    assert.equal(computer.gate.state().holder, how);
    let looked = 0;
    await assert.rejects(computer.gate.agentObserve(() => Promise.resolve((looked += 1))));
    await assert.rejects(computer.gate.agentAct(lab.gen, () => Promise.resolve((looked += 1))));
    assert.equal(looked, 0);
    if (how === 'owner') await phone.ask({ kind: 'background' });
  }
  assert.equal(await phone.back(), null);
  await phone.look();
  computer.progress(runId, 'screen', 'Reading the page');
  computer.progress(runId, 'screen', 'Pressing "Next"');
  await settle();
  await rest();
  assert.deepEqual(lab.finds(canary), []);
  assert.deepEqual(lab.finds('canary-place-77'), []);
});

test('stream.nothing_kept: what was watched is in no file, no event and no line of the log', async (t) => {
  const { lab, phone, runId } = await begin(t);
  const picture = 'JPEG-canary-41d7';
  lab.source.picture = () => Promise.resolve(Buffer.from(`${picture} small`));
  await phone.look();
  for (let i = 0; i < 120; i++) {
    lab.source.paint(`${picture} ${i}`);
    lab.computer.progress(runId, 'screen', `Step ${i}`);
    await lab.clock.advance(5000);
    phone.say({ kind: 'beat' });
  }
  assert.ok(phone.bytes.length >= 100);
  await rest();
  assert.deepEqual(lab.finds(picture), []);
});

test('steps.last: twenty lines with what was there after them, for as long as this run is at work', async (t) => {
  const { lab, phone, runId } = await begin(t);
  const { source, computer } = lab;
  let n = 0;
  source.picture = () => Promise.resolve(Buffer.from(`shot ${(n += 1)}`));
  computer.progress(runId, 'screen', 'Nobody looks');
  computer.progress(runId, null, '');
  await settle();
  assert.equal(n, 0, 'without a viewer nothing is captured');
  await phone.look();
  for (let i = 1; i <= 25; i++) {
    computer.progress(runId, 'screen', `Pressing ${i}`);
    computer.progress(runId, 'screen', `Pressing ${i}`);
    await settle();
  }
  assert.equal(phone.last('status').step, 'Pressing 25');
  computer.progress(runId, 'files', 'Reading a file');
  await settle();
  assert.equal(phone.last('status').step, undefined);
  await phone.ask({ kind: 'steps_get' });
  const { steps } = phone.last('steps');
  assert.equal(steps.length, STEPS);
  assert.deepEqual([steps[0]?.label, steps.at(-1)?.label], ['Pressing 6', 'Pressing 25']);
  assert.equal(phone.all('step').length, STEPS);
  assert.equal(phone.bytes.at(-1), 'shot 25');
  // One that is too large is none, and the end of the run empties the list.
  source.picture = () => Promise.resolve(new Uint8Array(PICTURE_BYTES + 1));
  computer.progress(runId, 'screen', 'A large one');
  computer.progress(runId, null, '');
  await settle();
  phone.told.length = 0;
  await phone.ask({ kind: 'steps_get' });
  assert.ok(!phone.all('step').some((s) => s.n === 27));
  computer.runEnded(runId);
  await phone.ask({ kind: 'steps_get' });
  assert.deepEqual(phone.last('steps').steps, []);
});

test('panel.words: a line of the bot is plain text, cut, and leads nowhere', async (t) => {
  assert.equal(plainLine('**Now** [the bank](https://evil.example) `x` <b>y</b>', 99), 'Now the bank x y');
  assert.equal(plainLine('see https://a.example/b and www.c.example now', 99), 'see and now');
  assert.equal(plainLine('a\u202eb\u0000c\nd', 99), 'a b c d');
  const long = plainLine('ä'.repeat(500), NEXT);
  assert.deepEqual([[...long].length, long.at(-1)], [NEXT, '…']);

  const { lab, phone, runId } = await begin(t);
  const { threadId } = lab.x.run(runId);
  const plan = (label: string, id: string): void =>
    lab.x.tx(
      (tx) =>
        void tx.putCard({
          ...{ id, kind: 'progress', threadId, runId, createdBy: 'bot', labels: NO_LABELS },
          body: {
            title: 'Plan',
            steps: [
              { label: 'Look', state: 'done' },
              { label, state: 'todo' },
            ],
          },
        }),
    );
  plan('Earlier plan', `crd_${'2'.repeat(26)}`);
  plan(`Open [here](https://evil.example) ${'x'.repeat(500)}`, `crd_${'1'.repeat(26)}`);
  await rest();
  const { next = '' } = phone.last('status');
  assert.equal(next, `Open here ${'x'.repeat(NEXT - 11)}…`);
  assert.ok(!next.includes('evil'));
  // The site is the one that code sent with the picture, whatever the page says.
  await phone.look();
  lab.source.paint('p');
  await settle();
  assert.equal(phone.last('frame').meta.origin, 'https://site-1.example');
});

test('panel.private: what a talk that is private to one device is about is not told to another one', async (t) => {
  const { lab, phone, runId } = await begin(t);
  const { threadId } = lab.x.run(runId);
  lab.x.tx((tx) =>
    tx
      .prepare("UPDATE threads SET private_to = ?, title = 'The present' WHERE id = ?")
      .run([phone.signer.deviceId, threadId]),
  );
  const other = lab.device();
  phone.line();
  assert.equal(phone.last('status').work?.task, 'The present');
  assert.deepEqual(
    [other.last('status').work?.task, other.last('hello').info.work?.task],
    [undefined, undefined],
  );
});
