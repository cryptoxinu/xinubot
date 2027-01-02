import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { InputEvent } from '@xinu/proto';
import { LOST_MS, SILENT_MS } from '../../src/computers/control.ts';
import { type AtWork, atWork, rest } from '../support/engine-start.ts';
import { type ComputerLab, type Eye, computerLab, press, typed } from '../support/computer-lab.ts';
import { settle } from '../support/fake-clock.ts';
import { tabId } from '../support/scripted-source.ts';
import { randomFrom } from '../support/temp-store.ts';

const CHECK = { key: 'check-1', box: { x: 100, y: 100, width: 300, height: 200 } };

/** The computer with a bot at work in it, and the owner's phone in front of it. */
async function begin(t: TestContext): Promise<{ lab: ComputerLab; phone: Eye; runId: string; w: AtWork }> {
  const lab = await computerLab(t);
  const w = await atWork(lab.x);
  const { run } = w;
  lab.source.works(run.id);
  const phone = lab.device();
  await phone.look();
  return { lab, phone, runId: run.id, w };
}

test('take.once: a signature counts once, for one computer, one device and one number', async (t) => {
  const { lab, phone } = await begin(t);
  const other = lab.device();
  const refused = async (eye: Eye, m: ReturnType<Eye['signed']>, code: string): Promise<void> => {
    const { gen } = lab;
    await eye.ask(m);
    assert.equal(eye.refusal(), code);
    assert.equal(lab.gen, gen, 'nothing has changed');
  };
  await refused(phone, phone.signed({ computer: 'cmp_other' }), 'approval_mismatch');
  await refused(phone, phone.signed({ gen: lab.gen - 1 }), 'stale_control');
  await refused(other, phone.signed(), 'bad_signature');
  const late = phone.signed();
  await phone.ask({ kind: 'beat' });
  await lab.clock.advance(4000);
  const first = phone.signed();
  await phone.ask(first);
  assert.equal(phone.holder, 'owner');
  assert.deepEqual([other.holder, other.last('control').control.takeId], ['owner', undefined]);
  await refused(phone, first, 'conflict');
  await refused(phone, late, 'stale_control');
  // Another device takes it with a signature that says so, and with no other.
  await refused(other, other.signed(), 'owner_in_control');
  const forced = other.signed({ force: true });
  await other.ask(forced);
  assert.deepEqual([other.holder, phone.last('control').control.deviceId], ['owner', other.signer.deviceId]);
  await phone.input(...press(1, 1));
  assert.equal(phone.refusal(), 'stale_control');
  // The app goes into the background: it is over, and what was signed for it does nothing again.
  await other.ask({ kind: 'background' });
  assert.equal(phone.holder, 'none');
  await refused(other, forced, 'conflict');
  await other.resumes();
  assert.equal(other.refusal(), 'stale_control');
  const before = phone.signed();
  await lab.x.crash();
  phone.line();
  await refused(phone, first, 'conflict');
  await refused(phone, before, 'stale_control');
  assert.equal(phone.holder, 'none');
});

test('take.not_beside: when the computer cannot be made to stand still, the owner does not get it', async (t) => {
  const { lab, phone } = await begin(t);
  lab.source.freezing = () => Promise.reject(new Error('the browser does not answer'));
  await phone.take();
  assert.equal(phone.holder, 'none');
  await phone.input(...press(1, 1));
  assert.equal(phone.refusal(), 'stale_control');
  assert.deepEqual(lab.source.of('owner'), []);
  // Nobody has it, and that is not the same as nobody at work: each device can give it back.
  const mac = lab.device({ kind: 'mac' });
  for (const eye of [phone, mac]) assert.equal(eye.last('control').control.waits, true);
  assert.equal(await mac.back(), null);
  assert.deepEqual([mac.holder, mac.last('control').control.waits], ['agent', undefined]);
  lab.source.works(null);
  assert.deepEqual([mac.holder, mac.last('control').control.waits], ['none', undefined]);
});

test('take.all_stop: from the take on nothing of the bot and no picture for another one', async (t) => {
  const { lab, phone, runId } = await begin(t);
  const { source, computer } = lab;
  const second = lab.device();
  const list = lab.device({ kind: 'mac' });
  await second.look();
  await list.look({ small: true, maxEdge: 320, fps: 1, kbps: 100 });
  source.paint('of the bot');
  await settle();
  assert.deepEqual(
    [phone, second, list].map((e) => e.bytes.length),
    [1, 1, 1],
  );
  // An act is under way and a button is down; another one is behind it.
  const { gen, value } = await computer.gate.agentObserve(() => Promise.resolve('page'));
  assert.equal(value, 'page');
  const sent = Promise.withResolvers<undefined>();
  source.down.add('left');
  const underWay = computer.gate.agentAct(gen, async () => {
    source.acted('drag');
    await sent.promise;
    return 'done';
  });
  const frozen = Promise.withResolvers<undefined>();
  source.freezing = () => frozen.promise;
  await phone.take();
  assert.equal(phone.holder, 'owner');
  for (const act of ['click', 'navigate', 'submit'])
    await assert.rejects(
      computer.gate.agentAct(gen, () => Promise.resolve(source.acted(act))),
      { code: 'owner_in_control' },
    );
  await assert.rejects(
    computer.gate.agentObserve(() => Promise.resolve('page')),
    { code: 'owner_in_control' },
  );
  // What the owner does waits until the bot's hand is off.
  await phone.input(...press(5, 5));
  assert.deepEqual(source.of('owner'), []);
  sent.resolve(undefined);
  await assert.rejects(underWay, { code: 'outcome_unknown' });
  frozen.resolve(undefined);
  await settle();
  assert.deepEqual(source.of('owner'), ['down 5,5', 'up 5,5']);
  assert.deepEqual([...source.down], []);
  assert.deepEqual(source.of('agent'), ['drag']);
  // Only the one in control is given what is there now, and the first is a whole picture.
  for (let i = 0; i < 5; i++) {
    source.paint('of the owner');
    await lab.clock.advance(1000);
  }
  assert.equal(phone.bytes.filter((b) => b === 'of the owner').length, 5);
  assert.ok(phone.all('frame').find((f) => f.meta.gen === lab.gen)?.meta.key);
  assert.deepEqual([second.bytes, list.bytes], [['of the bot'], ['of the bot']]);
  assert.equal(source.open.size, 1);
  assert.equal(second.last('control').control.deviceId, phone.signer.deviceId);
  // A line that joins now is told who has it, and shown nothing.
  const late = lab.device();
  await late.look();
  source.paint('of the owner');
  await settle();
  assert.deepEqual([late.holder, late.bytes], ['owner', []]);
  assert.ok(computer.stands(runId));
});

test('solve.narrow: without a signature only the check or the open page, and never more', async (t) => {
  const { lab, phone } = await begin(t);
  const { source } = lab;
  await phone.solve();
  assert.equal(phone.refusal(), 'challenge_lost');
  source.at().challenge = CHECK;
  source.change({});
  assert.deepEqual(phone.last('control').challenge, { at: tabId(1), name: 'site-1.example', signed: false });
  await phone.solve();
  assert.equal(phone.last('control').control.scope, 'challenge');
  source.paint('the check');
  await settle();
  assert.equal([...source.open][0]?.want.cut, 'challenge', 'only the check is shown');
  await phone.input(...press(150, 150));
  await phone.input(...press(50, 50));
  await phone.input(typed('abc'));
  assert.deepEqual(source.of('owner'), ['down 150,150', 'up 150,150', 'text abc']);
  assert.deepEqual(phone.last('input_answer').answer, { applied: 3, refused: [2] });
  // Neither the same line nor another device makes a whole take of it without a signature.
  await phone.ask({ kind: 'solve', scope: 'full' });
  assert.equal(phone.refusal(), 'invalid_argument');
  await phone.ask({ kind: 'take', owner: { body: '{}', keyId: 'k', signature: 's' } });
  assert.equal(phone.refusal(), 'approval_mismatch');
  // The check is gone: the scope with it, and the bot goes on.
  delete source.at().challenge;
  source.change({});
  await settle();
  assert.equal(phone.holder, 'agent');
  await phone.input(...press(150, 150));
  assert.equal(phone.refusal(), 'stale_control');

  // A page without a sign-in. As soon as it is another one it is over, before the next event.
  await phone.solve('public');
  await phone.input(...press(10, 10));
  source.at().origin = 'https://bank.example';
  source.at().signedIn = true;
  await phone.input(...press(11, 11));
  assert.deepEqual(source.of('owner').slice(3), ['down 10,10', 'up 10,10']);
  assert.notEqual(phone.holder, 'owner');
  await phone.solve('public');
  assert.equal(phone.refusal(), 'needs_approval');
  source.at().challenge = CHECK;
  await phone.solve();
  assert.equal(phone.refusal(), 'needs_approval');
});

test('challenge.signed: one face for the check on a page with a sign-in, and nothing beside it', async (t) => {
  const { lab, phone, runId } = await begin(t);
  const { source, computer } = lab;
  Object.assign(source.at(), { signedIn: true, challenge: CHECK });
  source.change({});
  assert.equal(phone.last('control').challenge?.signed, true);
  await phone.take({ scope: 'challenge' });
  assert.equal(phone.last('control').control.scope, 'challenge');
  assert.ok(!computer.stands(runId), 'the bot only waits for its page');
  const random = randomFrom(7);
  const events: InputEvent[] = Array.from({ length: 1000 }, () => {
    const [x, y] = [random(1280), random(800)];
    return random(3) === 0
      ? { kind: 'scroll', x, y, dx: 0, dy: 10 }
      : { kind: 'pointer', phase: (['down', 'move', 'up'] as const)[random(3)] ?? 'move', x, y };
  });
  for (let i = 0; i < events.length; i += 1) await phone.input(events[i] as InputEvent);
  const inside = (e: InputEvent): boolean => 'x' in e && e.x >= 100 && e.x < 400 && e.y >= 100 && e.y < 300;
  const reached = source.of('owner');
  assert.equal(reached.length, events.filter(inside).length);
  assert.ok(reached.length > 20);
  for (const r of reached) {
    const [x = 0, y = 0] = r.replace(/^\w+ /, '').split(',').map(Number);
    assert.ok(x >= 100 && x < 400 && y >= 100 && y < 300, r);
  }
  // What is filled in elsewhere raises no question: the owner could not reach it.
  source.left = ['filled_field'];
  source.down.add('left');
  source.at().challenge = { ...CHECK, key: 'another check' };
  await phone.input(...press(150, 150));
  await settle();
  assert.equal(phone.holder, 'agent');
  assert.deepEqual([...source.down], []);
  assert.equal(source.of('owner').length, reached.length);
  assert.equal(
    phone.all('control').some((c) => c.check !== undefined),
    false,
  );
});

test('resume.proof: a lost line goes on with the secret of its take alone', async (t) => {
  const { lab, phone } = await begin(t);
  await phone.take();
  await phone.input(typed('one'));
  const old = phone.last('hello').fresh;
  await phone.drop();
  assert.equal(lab.computer.gate.state().holder, 'owner');
  phone.line();
  await phone.resumes({ secret: Buffer.from('guessed') });
  assert.equal(phone.refusal(), 'bad_signature');
  await phone.resumes();
  assert.equal(phone.refusal(), 'stale_control', 'one try for each line');
  phone.line();
  await phone.resumes({ fresh: old });
  assert.equal(phone.refusal(), 'bad_signature', 'a proof that was heard on the line before');
  phone.line();
  const { gen } = lab;
  await phone.resumes({ gen });
  assert.equal(phone.refusal(), null);
  assert.equal(lab.gen, gen + 1);
  assert.deepEqual(phone.last('input_answer').answer, { applied: 1, refused: [] });
  await phone.input(typed('two'));
  assert.deepEqual(lab.source.of('owner'), ['text one', 'text two']);
  await phone.ask({ kind: 'background' });
  phone.line();
  await phone.resumes();
  assert.equal(phone.refusal(), 'stale_control');
});

test('no_timer_resume: only the owner lets the bot in again', async (t) => {
  const { lab, phone, runId, w } = await begin(t);
  const { x, clock } = lab;
  const { threadId } = x.run(runId);
  const isOut = async (what: string): Promise<void> => {
    await rest();
    assert.equal(lab.computer.gate.isClosed, true, what);
    assert.ok(lab.computers.stands(runId), what);
    await assert.rejects(
      lab.computer.gate.agentObserve(() => Promise.resolve(1)),
      {
        code: 'owner_in_control',
      },
    );
  };
  await phone.take();
  // The run stands still at its next call, as any does.
  const c = await x.call(w.ctx, 'screen', { op: 'look' });
  assert.equal(c.wait?.needs, 'owner_takeover');
  await w.end({ state: 'needs_owner', needs: 'owner_takeover', ref: c.stepId, until: null });
  // The owner sits in front of it for longer than a lost line may last.
  for (let i = 0; i < 180; i++) {
    await clock.advance(5000);
    phone.say({ kind: 'beat' });
  }
  await isOut('in control');
  assert.equal(phone.holder, 'owner');
  x.say(threadId, 'How far are you?');
  await isOut('a message in the chat');
  await phone.drop();
  await clock.advance(LOST_MS - 1);
  assert.equal(lab.computer.gate.state().holder, 'owner');
  await clock.advance(1);
  assert.equal(lab.computer.gate.state().holder, 'none');
  assert.equal(lab.asked.length, 1, 'the owner is asked once');
  await clock.advance(24 * 60 * 60_000);
  await isOut('a day later');
  assert.equal(lab.asked.length, 1);
  await x.crash();
  lab.source.change({});
  await isOut('a restart');
  await clock.advance(24 * 60 * 60_000);
  await isOut('a day after the restart');
  assert.equal(lab.asked.length, 1, 'and not again after a restart');
  phone.line();
  await phone.ask({ kind: 'pause' });
  await phone.ask({ kind: 'resume_run' });
  await isOut('the button of the pause');
  assert.equal(await phone.back(), null);
  assert.equal(lab.computer.gate.isClosed, false);
  assert.ok(!lab.computers.stands(runId));
});

test('take.silent: a line that says nothing for ten seconds is cut, and the button goes up', async (t) => {
  const { lab, phone } = await begin(t);
  await phone.take();
  await phone.input({ kind: 'pointer', phase: 'down', x: 3, y: 3 });
  await lab.clock.advance(3000);
  phone.say({ kind: 'beat' });
  await lab.clock.advance(SILENT_MS - 1);
  assert.deepEqual([...lab.source.down], ['left']);
  // The take does not wait for the look at the line, which comes every five seconds.
  await lab.clock.advance(1);
  assert.deepEqual([[...lab.source.down], phone.closed], [[], null]);
  await lab.clock.advance(5000);
  assert.deepEqual([phone.last('closed').reason, phone.closed], ['silent', 1000]);
  assert.deepEqual([...lab.source.down], []);
  assert.equal(lab.source.open.size, 0);
});

test('handback.check: what is still there waits for the word of the owner', async (t) => {
  const { lab, phone, runId } = await begin(t);
  const { source } = lab;
  for (const why of ['filled_field', 'password_field', 'owner_tab'] as const) {
    await phone.take();
    source.left = [why];
    // Before the owner has seen what is there, no answer to it counts.
    assert.deepEqual(await phone.back({ see: true, close: true }), { ok: false, why: [why] });
    assert.deepEqual([phone.holder, source.left], ['owner', [why]]);
    assert.ok(lab.computers.stands(runId));
    assert.deepEqual(await phone.back(), { ok: false, why: [why] });
    // Something else is there meanwhile: that was not shown.
    source.left = ['filled_field', 'password_field', 'owner_tab'];
    assert.deepEqual((await phone.back({ close: true }))?.why.length, 3);
    assert.equal(source.left.length, 3);
    if (why === 'owner_tab') assert.equal(await phone.back({ see: true }), null);
    else assert.equal(await phone.back({ close: true }), null);
    assert.equal(phone.holder, 'agent');
    assert.equal(source.left.length, why === 'owner_tab' ? 3 : 0);
    assert.ok(!lab.computers.stands(runId));
  }
  // Nobody can say what is there: then it is as if something were.
  await phone.take();
  source.looking = () => Promise.reject(new Error('no answer'));
  assert.deepEqual(await phone.back(), { ok: false, why: ['filled_field'] });
  assert.equal(phone.holder, 'owner');
});

test('handback.late: nobody gives back what was taken again meanwhile', async (t) => {
  const { lab, phone } = await begin(t);
  await phone.take();
  const looked = Promise.withResolvers<undefined>();
  lab.source.looking = () => looked.promise;
  phone.say({ kind: 'hand_back' });
  await settle();
  await phone.ask({ kind: 'hand_back' });
  assert.equal(phone.refusal(), 'conflict');
  const other = lab.device();
  await other.take({ force: true });
  looked.resolve(undefined);
  await settle();
  assert.equal(phone.refusal(), 'stale_control');
  assert.equal(other.holder, 'owner');
});

test('handback.void: what was seen before the owner came allows nothing after it', async (t) => {
  const { lab, phone } = await begin(t);
  const { gate } = lab.computer;
  const { gen } = await gate.agentObserve(() => Promise.resolve('page'));
  const reading = Promise.withResolvers<string>();
  const during = gate.agentObserve(() => reading.promise);
  await phone.take();
  lab.source.notes = { before: ['https://a.example'], after: ['https://b.example'] };
  assert.equal(await phone.back(), null);
  await assert.rejects(
    gate.agentAct(gen, () => Promise.resolve(lab.source.acted('old'))),
    {
      code: 'stale_control',
    },
  );
  reading.resolve('a page of the time before');
  await assert.rejects(during, { code: 'stale_control' });
  assert.deepEqual(lab.source.of('agent'), []);
  const now = await gate.agentObserve(() => Promise.resolve('page'));
  await gate.agentAct(now.gen, () => Promise.resolve(lab.source.acted('new')));
  assert.deepEqual(lab.source.of('agent'), ['new']);
});

test('input.accounted: over 100 changes of holder each event is applied once or reported refused', async (t) => {
  const { lab } = await begin(t);
  const random = randomFrom(11);
  const eyes = [lab.device(), lab.device({ kind: 'mac' })];
  let [named, changes, sent] = [0, 0, 0];
  const applied = new Set<string>();
  const refused = new Set<string>();
  const all = new Set<string>();
  while (changes < 100) {
    const eye = eyes[changes % 2] as Eye;
    if (eye.closed !== null) eye.line();
    await eye.take({ force: true });
    assert.equal(eye.refusal(), null);
    changes += 1;
    const { takeId } = eye;
    const mine = new Map<number, string>();
    const batches: { seq: number; events: InputEvent[] }[] = [];
    for (let seq = 1; seq <= 20; seq++) {
      const name = `e${(named += 1)}`;
      mine.set(seq, name);
      all.add(name);
      batches.push({ seq, events: [typed(name)] });
      sent += 1;
    }
    /** The last number that was carried out, as the device heard it. */
    let answer = { applied: 0, refused: [] as number[] };
    const heard = (): void => {
      const last = eye.all('input_answer').findLast((m) => m.takeId === takeId);
      if (last !== undefined) ({ answer } = last);
    };
    for (const b of batches) {
      const dice = random(20);
      if (dice === 0) continue; // lost on the way
      if (dice === 1) {
        // The line drops with this batch on it, and the device never hears of it.
        eye.say({ kind: 'input', batch: { ...b, gen: eye.gen, takeId, frame: 0 } });
        await eye.drop();
        eye.line();
        await eye.resumes({ gen: lab.gen });
        assert.equal(eye.refusal(), null);
        heard();
        await eye.batch({ ...b, takeId });
      } else await eye.batch({ ...b, takeId });
      if (dice === 2) await eye.batch({ ...b, takeId }); // once more
      if (dice === 3) await eye.batch({ ...(batches[random(b.seq)] ?? b), takeId }); // an old one
      heard();
    }
    heard();
    for (const [seq, name] of mine) {
      if (seq > answer.applied) refused.add(name);
      else (answer.refused.includes(seq) ? refused : applied).add(name);
    }
  }
  const reached = lab.source.of('owner').map((w) => w.replace('text ', ''));
  assert.equal(sent, 2000);
  assert.equal(new Set(reached).size, reached.length, 'none was done twice');
  assert.deepEqual([...applied].toSorted(), reached.toSorted(), 'what was called applied is what was done');
  assert.equal(applied.size + refused.size, all.size);
  assert.ok(refused.size > 20 && applied.size > 1500);
});

test('input.midway: an event that is on its way when the take ends is reported as refused, and nothing follows', async (t) => {
  const { lab, phone } = await begin(t);
  await phone.take();
  const arrives = Promise.withResolvers<undefined>();
  lab.source.arriving = () => arrives.promise;
  phone.say({
    kind: 'input',
    batch: { gen: phone.gen, takeId: phone.takeId, seq: 1, frame: 0, events: [typed('a'), typed('b')] },
  });
  await settle();
  const other = lab.device();
  await other.take({ force: true });
  await other.input(typed('c'));
  assert.deepEqual(lab.source.of('owner'), []);
  arrives.resolve(undefined);
  await settle();
  assert.deepEqual(lab.source.of('owner'), ['text a', 'text c']);
  assert.deepEqual(phone.last('input_answer').answer, { applied: 1, refused: [1] });
});
