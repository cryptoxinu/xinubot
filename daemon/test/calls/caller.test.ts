import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallsView } from '@xinu/proto';
import { sam } from '../support/fake-auth/profiles.ts';
import { until } from '../support/model-lab.ts';
import { CALLER, type Desk, ZONE, day, desk, notes, weekday } from './support/desk.ts';
import { OWNER } from './support/office.ts';

// What a caller is told, what stands in the calendar and what the owner reads are one and the same.

const OTHER = '+12125550177';
const promises = (x: Desk): Record<string, unknown>[] =>
  x.d.rows('SELECT kind, what, state FROM call_promises ORDER BY rowid').map((row) => ({ ...row }));
/** The owner is reached at another number from now on. */
async function movesTo(x: Desk, number: string): Promise<CallsView> {
  const n = x.line.codes.length;
  await x.d.phone.change('POST', '/calls/number', { ...OWNER, number });
  await until('the code', () => x.line.codes.length > n);
  const code = x.line.codes.at(-1)?.code ?? '';
  return (await x.d.phone.change('POST', '/calls/number', { code })) as unknown as CallsView;
}

test('caller.whole_time: a longer appointment is moved only where all of it is free', async (t) => {
  const x = await desk(t);
  await x.answers({ from: '16:00', to: '18:00' });
  const book = x.calendars.book(sam);
  const at = (time: string): { at: string; zone: string } => ({ at: `${day(2)}T${time}`, zone: ZONE });
  const own = book.put({ title: 'Ash Bell: a visit', start: at('10:00'), end: at('11:00') });
  for (let n = 0; n < 15; n += 1)
    book.put({
      ...{ title: 'Every day at five', start: { at: `${day(n)}T17:00`, zone: ZONE } },
      end: { at: `${day(n)}T18:00`, zone: ZONE },
    });
  x.line.thinks = () => ({});
  await x.rings();
  const free = await x.free();
  const late = free.findIndex((f) => /4:30/.test(f)) + 1;
  const early = free.findIndex((f) => /4:00/.test(f)) + 1;
  assert.ok(late > 0 && early > 0, free.join(' | '));
  const moves = (slot: number) => () => ({
    ...{ say: 'Done.', caller: { name: 'Ash Bell' } },
    promise: { kind: 'move', what: 'The visit', slot, from: `${day(2)}T10:00` },
  });
  x.line.thinks = (thought) => (thought.not === undefined ? moves(late)() : {});
  x.line.they(
    `This is Ash Bell. My visit is on ${weekday(2)} at ten in the morning. Can we make it half past four?`,
  );
  await until('it is refused', () => /not free any more/.test(x.line.thoughts.at(-1)?.not ?? ''));
  assert.equal(own.start.at, `${day(2)}T10:00`);
  x.line.thinks = moves(early);
  x.line.they('Then four?');
  await until('it is said', () => x.line.now().said.some((s) => /moved to .*4:00/.test(s)));
  assert.equal(promises(x).filter((p) => p['state'] === 'made').length, 1);
});

test('caller.only_taken: a move that the calendar has only taken is not said to be made, and nor is an undo', async (t) => {
  const x = await desk(t);
  await x.answers();
  const book = x.calendars.book(sam);
  const from = `${day(2)}T10:00`;
  const event = book.put({
    ...{ title: 'Ash Bell: a visit', start: { at: from, zone: ZONE } },
    end: { at: `${day(2)}T10:30`, zone: ZONE },
  });
  const moves = {
    ...{ say: 'Done, it is moved.', caller: { name: 'Ash Bell' } },
    promise: { kind: 'move', what: 'The visit', slot: 1, from },
  };
  const states = (): unknown[] => promises(x).map((p) => p['state']);
  x.line.thinks = () => ({});
  await x.rings();
  await x.free();
  x.calendars.acceptsNext = 'later';
  x.line.thinks = (thought) => (thought.not === undefined ? moves : {});
  x.line.they(`This is Ash Bell. My visit is on ${weekday(2)} at ten in the morning. Can we move it?`);
  await until('it is refused', () => /cannot find or move/.test(x.line.thoughts.at(-1)?.not ?? ''));
  assert.ok(!x.line.now().said.some((s) => /moved/.test(s)));
  assert.equal(event.start.at, from);
  assert.deepEqual(states(), ['unsure']);

  x.line.thinks = () => moves;
  x.line.they('Could you try it again?');
  await until('it is said', () => x.line.now().said.some((s) => /^All right, it's moved to /.test(s)));
  assert.deepEqual(states(), ['unsure', 'made']);
  const moved = event.start.at;
  assert.notEqual(moved, from);
  x.calendars.acceptsNext = 'later';
  await x.answer(x.card(), { kind: 'undo', promise: x.now().promises?.[1]?.id ?? '' });
  await until('the undo is over', () => !['made', 'undoing'].includes(String(states()[1])));
  assert.equal(states()[1], 'unsure');
  assert.equal(event.start.at, moved);
});

test('caller.each_set: one appointment that was moved does not let the next one be called moved', async (t) => {
  const x = await desk(t);
  await x.answers();
  const book = x.calendars.book(sam);
  const puts = (title: string, n: number, time: string, end: string) =>
    book.put({
      ...{ title, start: { at: `${day(n)}T${time}`, zone: ZONE } },
      end: { at: `${day(n)}T${end}`, zone: ZONE },
    });
  const visit = puts('Ash Bell: a visit', 2, '10:00', '10:30');
  const cleaning = puts('Ash Bell: a cleaning', 3, '14:00', '14:30');
  const moves = (what: string, slot: number, from: string) => ({
    ...{ say: 'Done.', caller: { name: 'Ash Bell' } },
    promise: { kind: 'move', what, slot, from },
  });
  const saidOf = (words: RegExp): string[] => x.line.now().said.filter((s) => words.test(s));
  x.line.thinks = () => ({});
  await x.rings();
  await x.free();
  x.line.thinks = () => moves('The visit', 1, `${day(2)}T10:00`);
  x.line.they(`This is Ash Bell. My visit is on ${weekday(2)} at ten in the morning. Can we move it?`);
  await until('the first one is moved', () => saidOf(/^All right, it's moved to /).length === 1);
  assert.notEqual(visit.start.at, `${day(2)}T10:00`);

  // Nobody has tried to move the second one.
  const before = x.line.thoughts.length;
  x.line.thinks = (thought) =>
    thought.not === undefined
      ? { say: "Your cleaning, it's moved too." }
      : { say: 'Which time would suit you for that one?' };
  x.line.they(`And my cleaning is on ${weekday(3)} at two in the afternoon. Can we move it too?`);
  await until('it asks', () => saidOf(/Which time would suit you/).length === 1);
  assert.ok(x.line.thoughts.slice(before).some((thought) => /Nothing is booked/.test(thought.not ?? '')));

  // The calendar has only taken it, and the model repeats what was true of the first one.
  const [told = ''] = saidOf(/^All right, it's moved to /);
  x.calendars.acceptsNext = 'later';
  x.line.thinks = (thought) =>
    thought.not === undefined ? moves('The cleaning', 2, `${day(3)}T14:00`) : { say: told };
  x.line.they('The first one that you have.');
  await until('it is not promised', () => saidOf(/get back to you/).length > 0);
  assert.equal(saidOf(/moved/).length, 1);
  assert.equal(cleaning.start.at, `${day(3)}T14:00`);
  assert.deepEqual(
    promises(x)
      .filter((p) => p['kind'] === 'move')
      .map((p) => p['state']),
    ['made', 'unsure'],
  );
});

test('caller.taken_back: once the owner has taken an appointment back, nobody tells the caller that it stands', async (t) => {
  const x = await desk(t);
  await x.answers();
  x.line.thinks = () => ({});
  await x.rings();
  const [first = ''] = await x.free();
  x.line.thinks = () => ({ say: 'Good.', promise: { kind: 'appointment', what: 'A visit', slot: 1 } });
  x.line.they('The first one, please.');
  const has = (words: RegExp): boolean => x.line.now().said.some((s) => words.test(s));
  await until('it is set', () => has(/That's set/));
  x.line.thinks = (thought) =>
    thought.not === undefined ? { say: `You're booked for ${first}.` } : { say: 'I have no news of it.' };
  // As long as it stands it may be said once more.
  x.line.they('When was that again?');
  await until('it is said again', () => has(/^You're booked for /));
  await x.answer(x.card(), { kind: 'undo', promise: x.now().promises?.[0]?.id ?? '' });
  await until('it is taken back', () => x.now().promises?.[0]?.state === 'undone');
  x.line.they('Sorry, when was it?');
  await until('it is not said any more', () => has(/I have no news of it/));
  assert.match(x.line.thoughts.at(-1)?.not ?? '', /Nothing is booked/);
  assert.equal(x.line.now().said.filter((s) => /booked/.test(s)).length, 1);
});

const VISIT = { say: 'Good.', promise: { kind: 'appointment', what: 'A visit', slot: 1 } };
const LATER = "I'll get back to you about that.";
for (const how of ['set', 'repeated'] as const)
  test(`caller.undone_waiting: words that it stands wait for the line, and go nowhere once it is taken back (${how})`, async (t) => {
    const x = await desk(t);
    await x.answers();
    x.line.thinks = () => ({});
    await x.rings();
    const [first = ''] = await x.free();
    const has = (words: RegExp): boolean => x.line.now().said.some((s) => words.test(s));
    const asksFor = (): void => {
      x.line.thinks = () => VISIT;
      x.line.they('The first one, please.');
    };
    if (how === 'repeated') {
      asksFor();
      await until('it is set', () => has(/That's set/));
    }
    const before = x.line.now().said.filter((s) => s.includes(first)).length;
    x.line.isSlow = true;
    x.line.thinks = () => ({ say: 'Parking is free.' });
    x.line.they('Is there parking?');
    await until('it speaks', () => has(/Parking is free/));
    // The order to be silent hangs, so whatever comes after it has to wait.
    let goOn = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    x.line.before = (q) => (q === 'hush' ? held : undefined);
    if (how === 'set') asksFor();
    else {
      x.line.thinks = () => ({ say: `You're booked for ${first}.` });
      x.line.they('When was that again?');
    }
    const words = how === 'set' ? "That's set" : "You're booked for";
    const lines = (): string[] => x.d.rows('SELECT text FROM call_lines_now').map((r) => String(r['text']));
    await until('it waits', () => lines().some((l) => l.includes(words)));
    await x.answer(x.card(), { kind: 'undo', promise: x.now().promises?.[0]?.id ?? '' });
    goOn();
    await until('they hear something else', () => has(/get back to you/));
    assert.equal(x.line.now().said.at(-1), `${LATER} Is there anything else?`);
    assert.equal(x.line.now().said.filter((s) => s.includes(first)).length, before);
    assert.ok(!lines().some((l) => l.includes(words)), 'nor is it written that it was said');
    assert.ok(promises(x).some((p) => p['kind'] === 'call_back' && p['state'] === 'open'));
    await until('it is taken back', () => x.now().promises?.[0]?.state === 'undone');
  });

test('caller.undone_reading: words that it stands are called off while the voice reads them out, and nobody hears them', async (t) => {
  const x = await desk(t);
  await x.answers();
  x.line.thinks = () => ({});
  await x.rings();
  await x.free();
  let goOn = (): void => undefined;
  const isRead = new Promise<void>((resolve) => {
    goOn = resolve;
  });
  let isReading = false;
  // Like the real line: the voice reads the words out first, and only then a sound of them goes out.
  const { line } = x.line.phone;
  const says = line.say.bind(line);
  line.say = async (id, o, signal) => {
    if (!o.text.includes("That's set")) return says(id, o, signal);
    isReading = true;
    const isOff = new Promise<void>((resolve) => {
      signal?.addEventListener('abort', () => resolve(), { once: true });
    });
    await Promise.race([isRead, isOff]);
    return signal?.aborted !== true && (await says(id, o, signal));
  };
  x.line.thinks = () => VISIT;
  x.line.they('The first one, please.');
  await until('it is read out', () => isReading);
  await x.answer(x.card(), { kind: 'undo', promise: x.now().promises?.[0]?.id ?? '' });
  goOn();
  const { said } = x.line.now();
  await until('they hear something else', () => said.some((s) => /get back to you/.test(s)));
  assert.equal(said.at(-1), `${LATER} Is there anything else?`);
  assert.ok(!said.some((s) => /That's set/.test(s)));
  const lines = x.d.rows('SELECT text FROM call_lines_now').map((r) => String(r['text']));
  assert.ok(!lines.some((l) => /That's set/.test(l)), 'nor is it written that it was said');
  assert.ok(promises(x).some((p) => p['kind'] === 'call_back' && p['state'] === 'open'));
  await until('it is taken back', () => x.now().promises?.[0]?.state === 'undone');
});

test('caller.undone_speaking: whoever hears just now that it is set is told otherwise, and the call ends as it was to', async (t) => {
  const x = await desk(t);
  await x.answers();
  x.line.thinks = () => ({});
  await x.rings();
  await x.free();
  x.line.isSlow = true;
  x.line.thinks = () => ({ ...VISIT, ends: true });
  x.line.they('The first one, please.');
  await until('it is being said', () => x.line.now().said.some((s) => /That's set/.test(s)));
  const { hushed } = x.line.now();
  await x.answer(x.card(), { kind: 'undo', promise: x.now().promises?.[0]?.id ?? '' });
  await until('they hear something else', () => x.line.now().said.at(-1) === `${LATER} Thank you, goodbye.`);
  assert.ok(x.line.now().hushed > hushed, 'the words before it were cut off');
  await until('it is taken back', () => x.now().promises?.[0]?.state === 'undone');
  x.line.spoken();
  const body = await x.over();
  assert.equal(x.line.now().said.filter((s) => /That's set/.test(s)).length, 1);
  assert.deepEqual(
    promises(x).map((p) => p['kind']),
    ['appointment', 'call_back'],
  );
  assert.equal(body.promises?.[0]?.state, 'undone');
});

test('caller.two_at_once: two callers want the same time, and one of them has it', async (t) => {
  const x = await desk(t);
  await x.answers();
  const book = x.calendars.book(sam);
  x.line.thinks = () => ({});
  await x.rings();
  const [first = ''] = await x.free();
  const one = x.line.now();
  await x.rings('+12125550102');
  assert.equal((await x.free())[0], first);
  const two = x.line.now();
  x.line.thinks = (thought) =>
    thought.not === undefined
      ? { say: 'Good.', promise: { kind: 'appointment', what: 'A visit', slot: 1 } }
      : { say: 'That one is gone, sorry.' };
  for (const call of [one, two]) x.line.they('The first one, please.', { on: call });
  const has = (c: typeof one, words: RegExp): boolean => c.said.some((s) => words.test(s));
  await until('both have an answer', () =>
    [one, two].every((c) => has(c, /That's set/) || has(c, /gone, sorry/)),
  );
  assert.equal([one, two].filter((c) => has(c, /That's set/)).length, 1);
  assert.equal(book.entries.filter((e) => /: Appointment$/.test(e.title) && !e.gone).length, 1);
});

test('caller.gone_before: they hang up before they hear that it is set, and the owner reads that', async (t) => {
  const x = await desk(t);
  await x.answers();
  x.line.thinks = () => ({});
  await x.rings();
  await x.free();
  x.line.isSlow = true;
  x.line.thinks = () => ({ say: 'Good.', promise: { kind: 'appointment', what: 'A visit', slot: 1 } });
  x.line.they('The first one, please.');
  await until('it is being said', () => x.line.now().said.some((s) => /That's set/.test(s)));
  x.line.spoken({ cut: true });
  x.line.now().isOver = true;
  const body = await x.over();
  assert.equal(body.promises?.[0]?.state, 'made');
  const date = body.promises?.[0]?.what.slice('Appointment: '.length) ?? '';
  assert.ok(date.length > 0);
  const doubt = `Nobody can say whether they heard it: All right, ${date}. That's set.`;
  assert.deepEqual(body.left, [doubt]);
  assert.ok(notes(x.d)[0]?.includes(`Still open: ${doubt}`));
});

test('caller.said_again: they talk into the words that it is set, and hear them with the next ones', async (t) => {
  const x = await desk(t);
  await x.answers();
  x.line.thinks = () => ({});
  await x.rings();
  const [first = ''] = await x.free();
  x.line.isSlow = true;
  x.line.thinks = () => ({ say: 'Good.', promise: { kind: 'appointment', what: 'A visit', slot: 1 } });
  x.line.they('The first one, please.');
  await until('it is being said', () => x.line.now().said.some((s) => /That's set/.test(s)));
  x.line.thinks = () => ({ say: 'Parking is free.' });
  x.line.they('And is there parking?');
  const again = `All right, ${first}. That's set. Parking is free.`;
  await until('it is said once more', () => x.line.now().said.at(-1) === again);
  x.line.spoken();
  await until('nothing is open', () => x.now().left === undefined);
  assert.equal(promises(x).length, 1);
});

test('caller.switched_off: whoever switches answering off or is reached elsewhere counts up to the moment of picking up', async (t) => {
  const x = await desk(t);
  await x.answers({ appointments: false });
  let isOff = false;
  x.line.before = async (q) => {
    if (q !== 'service' || isOff) return;
    isOff = true;
    await x.d.phone.change('POST', '/calls/answering/off', {});
  };
  x.line.rings(CALLER);
  await until('it is switched off meanwhile', () => isOff);
  await x.d.waited(60_000);
  assert.equal(x.line.takes.length, 0);
  assert.deepEqual(x.cards(), []);
});

test('caller.new_number: with another number of the owner nobody is answered before they sign again', async (t) => {
  const x = await desk(t);
  await x.answers({ appointments: false });
  const view = await movesTo(x, OTHER);
  assert.equal(view.answers, false);
  x.line.rings(CALLER);
  await x.d.waited(60_000);
  assert.equal(x.line.takes.length, 0);
  await x.answers({ appointments: false });
  await until('the one that rings is answered', () => x.line.takes.length === 1);
});

test('caller.rings_new: during a call the owner is rung where they are reached now', async (t) => {
  const x = await desk(t);
  await x.answers({ appointments: false });
  await x.rings();
  await movesTo(x, OTHER);
  await x.answer(x.card(), { kind: 'take' });
  await until('their telephone rings', () => x.line.now().owner === 'rings');
  assert.equal(x.line.now().ownerAt, OTHER);
});

test('caller.urgent_kept: an emergency is with the owner though the caller hangs up while they wait', async (t) => {
  const x = await desk(t);
  await x.answers({ appointments: false });
  await x.rings();
  const words = "It's an emergency, the basement is under water.";
  x.line.they(words);
  await until('the owner is wanted', () => x.now().live?.needs === 'urgent');
  assert.deepEqual(promises(x), [{ kind: 'message', what: words, state: 'open' }]);
  x.line.they('Please come to Mill Street.');
  await until('that is there too', () => /Mill Street/.test(x.now().caller?.wants ?? ''));
  x.line.now().isOver = true;
  const body = await x.over();
  assert.equal(body.caller?.kind, 'urgent');
  assert.match(notes(x.d)[0] ?? '', /^Urgent\. Unknown caller called\. It's an emergency.*Mill Street/);
});

test('caller.owed: whoever asks for a person is owed a call back at once, and not once the owner has come', async (t) => {
  const x = await desk(t);
  await x.answers({ appointments: false });
  await x.rings();
  x.line.they('Is this a recording?');
  await until('the owner is wanted', () => x.now().live?.needs === 'who');
  assert.deepEqual(
    promises(x).map((p) => [p['kind'], p['state']]),
    [['call_back', 'open']],
  );
  assert.match(x.now().left?.[0] ?? '', /asked who or what was speaking/);
  await x.answer(x.card(), { kind: 'take' });
  await until('their telephone rings', () => x.line.now().owner === 'rings');
  x.line.owner(true);
  await until('they are on the line', () => x.now().live?.owner === 'on');
  assert.deepEqual([promises(x), x.now().left], [[], undefined]);
});

test('caller.words_count: a call back that the bot only speaks of is written down', async (t) => {
  const x = await desk(t);
  await x.answers({ appointments: false });
  await x.rings();
  x.line.thinks = () => ({ say: "I'll get back to you about that. Goodbye.", ends: true });
  x.line.they('Do you repair bicycles?');
  const body = await x.over();
  assert.deepEqual(
    body.promises?.map((p) => [p.what, p.state]),
    [['Get back to them. They said: Do you repair bicycles?', 'open']],
  );
});
