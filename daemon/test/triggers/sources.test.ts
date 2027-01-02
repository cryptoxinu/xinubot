import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { XinuError } from '../../src/errors.ts';
import {
  type Look,
  type SourceName,
  type TriggerSource,
  type Watch,
  sourceOf,
} from '../../src/scheduler/triggers/port.ts';
import { wordsFault } from '../../src/tools/not-yet.ts';
import { rest } from '../support/engine-start.ts';
import { DAY, HOUR, MINUTE, id, tells } from '../support/scheduler-lab.ts';
import { untilStopped } from '../support/scripted-worker.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import {
  ACCOUNTS,
  Feed,
  byMail,
  bySlack,
  dieAt,
  speaks,
  triggersLab,
  watches,
} from '../support/triggers-lab.ts';

const calendar = { kind: 'calendar', account: ACCOUNTS.calendar, before: true, offset: 10 } as const;
const registered = (name: string, params: JsonObject): Trigger => ({
  ...{ kind: 'event_source', extract: { type: 'text' }, state: 'changed', cooldown: 0 },
  source: { type: 'registered', name, params },
});
const placesWith = (params: JsonObject): Trigger => registered('places', params);
const places = placesWith({});

test('source.fixtures: without its source it is not switched on, and the owner hears in their own words what to do', async (t) => {
  const lab = await triggersLab(t, { 'message:mail': new Feed() });
  await lab.make(watches('mail', byMail));
  for (const [trigger, words] of [
    [bySlack, /^I cannot watch Slack now: .* is off\. The health page shows it\.$/],
    [calendar, /^I cannot watch calendars now: .* is off\./],
    [
      { kind: 'tracker', space: 'personal', collection: 'cars', when: { op: 'created' } },
      /^I cannot watch trackers now: .* is off\./,
    ],
    [places, /^I cannot watch "places" now: /],
  ] as const)
    assert.throws(
      () => lab.propose(watches('other', trigger)),
      { code: 'unsupported', message: words, details: { kind: 'needs_you', field: 'trigger' } },
      trigger.kind,
    );
});

test('source.words: an account whose messages nobody reads is said to be one, and never to be on its way', () => {
  const said = (name: SourceName): string => {
    try {
      sourceOf(name);
    } catch (e) {
      assert.ok(e instanceof XinuError);
      assert.deepEqual([e.code, e.details], ['unsupported', { kind: 'needs_you', field: 'trigger' }], name);
      // No name of ours, no lane and no promise.
      assert.equal(wordsFault({ kind: 'needs_you', what: e.message }), null, name);
      assert.doesNotMatch(e.message, /message:|calendar:|\bL\d|\byet\b/, name);
      return e.message;
    }
    return assert.fail(`${name} has a source`);
  };
  assert.match(said('message:x'), /^I do not read direct messages on X, .* Choose mail, Slack, Telegram/);
  assert.match(said('message:github'), /^This account has no messages that I can watch\./);
  assert.match(said('calendar:mail'), /^This account has no calendar that I can watch\./);
  assert.match(said('message:apple_messages'), /^I cannot watch Messages on the Mac now: .* is off\./);
});

test('source.fixtures: what was there before starts nothing, each new thing once, at its pace or when it is told', async (t) => {
  const mail = new Feed();
  mail.add('old');
  const lab = await triggersLab(t, { 'message:mail': mail });
  await lab.make(watches('mail', byMail));
  assert.deepEqual(mail.looks, [], 'the first look is at its first time');
  mail.add('one');
  await lab.pass(5 * MINUTE);
  assert.deepEqual([mail.looks.length, lab.all('mail').map((o) => o.key)], [1, ['one']]);
  assert.deepEqual(lab.scripts.seen.at(-1)?.input.events, [{ key: 'one' }]);
  await lab.pass(HOUR, MINUTE);
  assert.equal(mail.looks.length, 13, 'every five minutes');
  mail.add('two');
  await lab.tell('message:mail');
  assert.deepEqual(
    lab.all('mail').map((o) => o.key),
    ['one', 'two'],
  );

  // It is told of something while a look is at work, and looks once more.
  const gate = Promise.withResolvers<undefined>();
  mail.gate = gate.promise;
  mail.add('three');
  await lab.tell('message:mail');
  mail.add('four');
  await lab.tell('message:mail');
  mail.gate = null;
  gate.resolve(undefined);
  await rest();
  assert.deepEqual(
    lab.all('mail').map((o) => o.key),
    ['one', 'two', 'three', 'four'],
  );

  // A long backlog comes a page at a time, without a pause.
  mail.page = 2;
  for (const n of ['5', '6', '7', '8', '9']) mail.add(n);
  await lab.tell('message:mail');
  assert.equal(lab.all('mail').length, 9);
});

test('source.registered: polled at its pace and at the time that it knows, and what it says holds is what is worked on', async (t) => {
  const car = new Feed();
  car.every = 60;
  const lab = await triggersLab(t, { 'registered:places': car });
  await lab.make(watches('car', places));
  car.at = lab.b.clock.now() + 90 * MINUTE;
  car.add('soon');
  await lab.pass(60 * MINUTE, MINUTE);
  assert.equal(car.looks.length, 1);
  await lab.pass(29 * MINUTE, MINUTE);
  assert.equal(car.looks.length, 1);
  await lab.pass(MINUTE);
  assert.equal(car.looks.length, 2, 'at its own time, before the next hour');
  car.at = null;

  // It has changed before the work could begin.
  const before = lab.scripts.seen.length;
  car.holds = (keys, when) => ({ keys: when === 'start' ? [] : keys });
  car.add('moved');
  await lab.tell('registered:places');
  assert.deepEqual([lab.all('car').at(-1)?.state, lab.all('car').at(-1)?.reason], ['gated_out', 'changed']);
  assert.equal(lab.scripts.seen.length, before);

  // It has changed while the work went on: nothing is told.
  lab.scripts.answer = () => ({ result: 'report', text: 'Your car is due.' });
  car.holds = (keys, when) => ({ keys: when === 'delivery' ? [] : keys });
  car.add('gone');
  await lab.tell('registered:places');
  assert.equal(lab.scripts.seen.length, before + 1);
  assert.deepEqual([lab.all('car').at(-1)?.state, lab.told('text')], ['gated_out', []]);
  car.holds = (keys) => ({ keys });
  car.add('there');
  await lab.tell('registered:places');
  assert.deepEqual([lab.all('car').at(-1)?.state, lab.told('text')], ['done', ['Your car is due.']]);
});

test('source.account: what a registered source is given as its account counts as that of any other trigger', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'registered:places': feed });
  const of = (account: Json): Trigger => placesWith({ account });
  const set = (change: string): void =>
    void lab.b.tx((x) => x.prepare(`UPDATE accounts SET ${change} WHERE id = ?`).run([ACCOUNTS.mail]));
  await lab.make(watches('mine', of(ACCOUNTS.mail)));
  await lab.make(watches('other', of(ACCOUNTS.slack)));
  feed.add('one');
  await lab.tell('registered:places');
  assert.deepEqual(lab.all('mine')[0]?.labels, {
    ...{ spaces: ['personal'], private: true, untrusted: true, privateSources: [ACCOUNTS.mail] },
  });

  // It does not work: that one is held, by whoever finds out first, and goes on after it.
  const says = lab.b.port('accountHolds');
  lab.b.tx((x) => says.hold(x, ACCOUNTS.mail));
  const causes = (slug: string) => lab.stored(slug).holds.map((h) => h.cause);
  assert.deepEqual([causes('mine'), causes('other')], [[`account:${ACCOUNTS.mail}`], []]);
  lab.b.tx((x) => says.release(x, ACCOUNTS.mail));
  set("state = 'needs_sign_in'");
  feed.add('two');
  await lab.tell('registered:places');
  assert.deepEqual([causes('mine'), lab.all('mine').length], [[`account:${ACCOUNTS.mail}`], 1]);
  set("state = 'ok'");
  lab.b.tx((x) => says.release(x, ACCOUNTS.mail));
  await rest();
  assert.equal(lab.all('mine').at(-1)?.key, 'two');

  // Somebody else is signed in there: that is not what the owner signed.
  set('binding = 2');
  feed.looks = [];
  feed.add('three');
  await lab.tell('registered:places');
  assert.deepEqual([feed.looks, lab.notices('automation_changed').length], [['other'], 1]);

  // One of another space, one that nobody has, and what is no id.
  set("space = 'work'");
  const none = 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ9';
  for (const account of [ACCOUNTS.mail, none, [ACCOUNTS.slack], null])
    assert.throws(
      () => lab.propose(watches('new', of(account))),
      /not one of its space/,
      JSON.stringify(account),
    );
});

test('source.confirm: a source asks its service before the work, and what does not hold any more starts nothing', async (t) => {
  const feed = new Feed();
  const asked: string[][] = [];
  let green: string[] = [];
  feed.confirm = (_, keys) => {
    asked.push([...keys]);
    const events = keys.includes('changed') ? [{ now: 'as it is' }] : [];
    return Promise.resolve({ keys: keys.filter((k) => !green.includes(k) && k !== 'changed'), events });
  };
  const lab = await triggersLab(t, { 'registered:places': feed });
  await lab.make(watches('checks', places));
  const last = () => lab.all('checks').at(-1);
  green = ['one'];
  feed.add('one');
  await lab.tell('registered:places');
  assert.deepEqual([last()?.state, last()?.reason, lab.scripts.seen], ['gated_out', 'changed', []]);
  feed.add('two');
  feed.add('changed');
  await lab.tell('registered:places');
  assert.deepEqual(asked, [['one'], ['two', 'changed']]);
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ key: 'two' }, { now: 'as it is' }]],
  );
});

test('source.confirm: a source that handles outages keeps its firing beyond a day, even across restart', async (t) => {
  const feed = Object.assign(new Feed(), { keepsPending: true as const });
  const lab = await triggersLab(t, { 'registered:places': feed });
  await lab.make(watches('checks', places));
  feed.confirm = (_, keys) => Promise.resolve({ keys: [], later: keys });
  feed.add('one');
  await lab.tell('registered:places');
  await lab.pass(26 * HOUR, 5 * MINUTE);
  assert.deepEqual(lab.states('checks'), ['due']);
  assert.equal(lab.stored('checks').failures, 0);
  feed.confirm = (_, keys) => Promise.resolve({ keys });
  await lab.b.crash();
  await lab.pass(3 * MINUTE, MINUTE);
  assert.deepEqual(lab.states('checks'), ['nothing_to_do']);
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ key: 'one' }]],
  );
});

test('source.confirm: while nobody knows nothing starts, nothing is lost, and after a day it has failed', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'registered:places': feed });
  await lab.make(watches('checks', places));
  let asked = 0;
  let stopped = 0;
  // It never answers, and heeds that it is cut off.
  feed.confirm = (_, __, signal) => {
    asked++;
    signal.addEventListener('abort', () => void stopped++, { once: true });
    return new Promise(() => undefined);
  };
  feed.add('one');
  await lab.tell('registered:places');
  await lab.pass(29_000);
  assert.deepEqual([asked, stopped, lab.states('checks')], [1, 0, ['due']]);
  await lab.pass(1000);
  assert.deepEqual([asked, stopped, lab.states('checks'), lab.scripts.seen], [1, 1, ['due'], []]);

  feed.confirm = () => {
    asked++;
    return Promise.reject(new Error('it is out of order'));
  };
  await lab.pass(HOUR, MINUTE);
  assert.ok(asked >= 5 && asked <= 7, `less and less often: ${asked}`);
  // What comes meanwhile is one with it, and is a reason to ask at once.
  const before = asked;
  feed.add('two');
  await lab.tell('registered:places');
  assert.deepEqual([asked, lab.states('checks')], [before + 1, ['due', 'coalesced']]);

  // A process that comes after this one asks anew.
  feed.confirm = (_, keys) => Promise.resolve({ keys });
  await lab.b.crash();
  await lab.pass(3 * MINUTE, MINUTE);
  assert.deepEqual(lab.states('checks'), ['nothing_to_do', 'coalesced']);
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ key: 'one' }, { key: 'two' }]],
  );

  feed.confirm = () => Promise.reject(new Error('it is out of order'));
  feed.add('three');
  await lab.tell('registered:places');
  await lab.pass(23 * HOUR, 5 * MINUTE);
  assert.equal(lab.all('checks').at(-1)?.state, 'due');
  await lab.pass(3 * HOUR, 5 * MINUTE);
  assert.deepEqual(
    [lab.all('checks').at(-1)?.state, lab.all('checks').at(-1)?.reason],
    ['failed', 'not_known'],
  );
  assert.deepEqual([lab.stored('checks').failures, lab.scripts.seen.length], [1, 1]);
});

test('source.confirm: what is not known right before the start waits, and an event that has changed is given as it is', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'registered:places': feed });
  await lab.make(watches('checks', places));
  feed.confirm = (_, keys) =>
    Promise.resolve({ keys, as: Object.fromEntries(keys.map((k) => [k, { now: `${k} elsewhere` }])) });
  // Something came between that answer and the start.
  feed.holds = (keys, when) => (when === 'start' ? { keys: [], unknown: true } : { keys });
  feed.add('one');
  await lab.tell('registered:places');
  assert.deepEqual([lab.states('checks'), lab.scripts.seen], [['due'], []]);
  feed.holds = (keys) => ({ keys });
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual(lab.states('checks'), ['nothing_to_do']);
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ now: 'one elsewhere' }]],
  );
});

test('source.first_look: one that wants its first look at once does not wait for its round', async (t) => {
  const feed = new Feed();
  feed.nextAt = () => (feed.looks.length === 0 ? 0 : null);
  const lab = await triggersLab(t, { 'registered:places': feed });
  await lab.make(watches('checks', places));
  await rest();
  assert.equal(feed.looks.length, 1, 'no time has passed');
  await lab.pass(1000);
  assert.equal(feed.looks.length, 1);
});

test('source.confirm: without its account the service is not asked', async (t) => {
  const mail = new Feed();
  const asked: string[] = [];
  mail.confirm = (_, keys) => {
    asked.push(...keys);
    return Promise.resolve({ keys });
  };
  const lab = await triggersLab(t, { 'message:mail': mail });
  await lab.make(watches('mail', byMail));
  const set = (state: string): void =>
    void lab.b.tx((x) => x.prepare('UPDATE accounts SET state = ? WHERE id = ?').run([state, ACCOUNTS.mail]));
  set('needs_sign_in');
  lab.b.tx((x) => lab.b.port('fire')(x, id('mail'), { key: 'one', labels: NO_LABELS }));
  await rest();
  assert.deepEqual([asked, lab.states('mail')], [[], ['due']]);
  set('ok');
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([asked, lab.states('mail')], [['one'], ['nothing_to_do']]);
});

test('source.registered: what a run wrote about something that has changed since is put away, and no phone is told', async (t) => {
  const car = new Feed();
  const lab = await triggersLab(t, { 'registered:places': car });
  await lab.make(watches('car', places, { prompt: 'Say when to bring it back.' }));
  let holds = true;
  car.holds = (keys) => ({ keys: holds ? keys : [] });
  lab.b.worker.usual = async (ctx) => {
    holds = false;
    return tells('Bring the car back by six.')(ctx);
  };
  car.add('rental');
  await lab.tell('registered:places');
  assert.deepEqual([lab.states('car'), lab.pushes.sent], [['gated_out'], []]);
  assert.deepEqual(
    lab.b
      .read((r) => r.prepare("SELECT state FROM cards WHERE kind = 'text'").all([]))
      .map((c) => c['state']),
    ['superseded'],
  );
  holds = true;
  lab.b.worker.usual = tells('Bring it back by eight.');
  car.add('rental:2');
  await lab.tell('registered:places');
  assert.deepEqual([lab.states('car'), lab.pushes.sent.length], [['gated_out', 'done'], 1]);
});

test('source.confirm: the day in which it is asked again outlasts a restart, and its end is told once, alone too', async (t) => {
  const feed = new Feed();
  feed.names = (_r, _w, keys) => keys.map((k) => `the place ${k}`);
  const lab = await triggersLab(t, { 'registered:places': feed });
  await lab.make(watches('checks', places));
  feed.confirm = () => Promise.reject(new Error('it is out of order'));
  const last = () => [lab.all('checks').at(-1)?.state, lab.all('checks').at(-1)?.reason];
  for (const [i, key] of ['one', 'two', 'three', 'four'].entries()) {
    feed.add(key);
    await lab.tell('registered:places');
    for (let restarts = 0; restarts < 2; restarts++) {
      await lab.pass(10 * HOUR, 30 * MINUTE);
      assert.deepEqual([last()[0], lab.notices('automation_failed').length], ['due', i]);
      await lab.b.crash();
    }
    // What lies between the last try and a restart counts for nothing, which was up to an hour each time.
    await lab.pass(8 * HOUR, 30 * MINUTE);
    assert.deepEqual([last(), lab.notices('automation_failed').length], [['failed', 'not_known'], i + 1]);
    assert.match(
      lab.notices('automation_failed').at(-1) ?? '',
      new RegExp(`did not start: .*the place ${key}$`),
    );
  }
  assert.deepEqual([lab.stored('checks').failures, lab.scripts.seen], [4, []]);
});

test('source.confirm: one that is never known does not live on beside those that are, and is told of after its day', async (t) => {
  const feed = new Feed();
  feed.names = (_r, _w, keys) => [...keys];
  const lab = await triggersLab(t, { 'registered:places': feed });
  await lab.make(watches('checks', places));
  feed.confirm = (_, keys) =>
    Promise.resolve({ keys: keys.filter((k) => k !== 'stuck'), later: keys.filter((k) => k === 'stuck') });
  feed.add('stuck');
  for (let n = 1; n <= 27; n++) {
    feed.add(`fine:${n}`);
    await lab.tell('registered:places');
    await lab.pass(HOUR, 10 * MINUTE);
    if (n < 23) assert.deepEqual(lab.notices('automation_failed'), [], `after ${n} hours`);
  }
  const of = (key: string) => lab.all('checks').find((o) => o.key === key);
  assert.deepEqual([of('stuck')?.state, of('stuck')?.reason], ['failed', 'not_known']);
  assert.equal(lab.notices('automation_failed').length, 1);
  assert.match(lab.notices('automation_failed').join(), /: stuck$/);
  for (let n = 1; n <= 27; n++)
    assert.ok(['nothing_to_do', 'coalesced'].includes(of(`fine:${n}`)?.state ?? ''), String(n));
});

test('source.learned: what a confirmation found out stands in the state of the watch, and a look at work begins again', async (t) => {
  const feed = new Feed();
  const given: Json[] = [];
  const poll = feed.poll.bind(feed);
  feed.poll = async (w, state) => {
    given.push(state);
    const look = await poll(w, state);
    return { ...look, state: { ...(state as JsonObject), ...(look.state as JsonObject) } };
  };
  const lab = await triggersLab(t, { 'registered:places': feed });
  await lab.make(watches('checks', places));
  const asked = Promise.withResolvers<undefined>();
  feed.confirm = async () => {
    await asked.promise;
    return { keys: [], learned: (state) => ({ ...(state as JsonObject), gone: 'one' }) };
  };
  feed.add('one');
  await lab.tell('registered:places');
  const gate = Promise.withResolvers<undefined>();
  feed.gate = gate.promise;
  feed.add('two');
  await lab.tell('registered:places');
  asked.resolve(undefined);
  await rest();
  assert.deepEqual(given.at(-1), { seen: 1 }, 'the look began before that');
  feed.gate = null;
  gate.resolve(undefined);
  await rest();
  assert.deepEqual(given.at(-1), { seen: 1, gone: 'one' });
  assert.deepEqual(
    lab.all('checks').map((o) => o.key),
    ['one', 'two'],
  );
});

/** One firing about which nobody can say anything, and what became of it. */
async function unknown(t: TestContext, o: { isOffline?: () => boolean } = {}) {
  const feed = new Feed();
  feed.names = (_r, _w, keys) => [...keys];
  let asked = 0;
  feed.confirm = () => {
    asked++;
    return Promise.reject(new Error('it is out of order'));
  };
  const lab = await triggersLab(t, { 'registered:places': feed }, o);
  await lab.make(watches('checks', places));
  feed.add('one');
  await lab.tell('registered:places');
  return {
    ...{ lab, feed, asked: () => asked },
    now: () => [lab.all('checks')[0]?.state, lab.notices('automation_failed').length],
  };
}
const WAITS = ['due', 0];
const ENDED = ['failed', 1];

test('source.confirm: what the Mac slept is no time in which nobody could say it, and one failed try after it ends nothing', async (t) => {
  const { lab, asked, now } = await unknown(t);
  await lab.pass(MINUTE);
  await lab.b.clock.jump(60 * HOUR);
  await rest();
  assert.deepEqual(now(), WAITS);
  // It is awake now, and asks at once and soon again.
  const before = asked();
  await lab.pass(5 * MINUTE, MINUTE);
  assert.ok(asked() >= before + 2, String(asked() - before));
  assert.deepEqual(now(), WAITS);
  // Nearly a day, a night, and the one try that would have been the end of it.
  await lab.pass(23 * HOUR + 30 * MINUTE, 10 * MINUTE);
  await lab.b.clock.jump(10 * HOUR);
  await rest();
  assert.deepEqual(now(), WAITS);
  await lab.pass(3 * HOUR, 10 * MINUTE);
  assert.deepEqual(now(), ENDED);
});

test('source.confirm: right before the end of the day it still takes three failed tries since the Mac woke up', async (t) => {
  const { lab, now } = await unknown(t);
  lab.b.tx((x) => x.prepare('UPDATE occurrences SET unknown_since = unknown_at - ?').run([DAY - 30_000]));
  await lab.b.clock.jump(HOUR);
  // It settles for two minutes, asks, and asks again after one more and after two more.
  await lab.pass(3.5 * MINUTE, MINUTE / 2);
  assert.deepEqual([lab.all('checks')[0]?.unknownTries, now()], [2, WAITS]);
  await lab.pass(2 * MINUTE, MINUTE / 2);
  assert.deepEqual(now(), ENDED);
});

test('source.confirm: a sleep that comes over a try counts for nothing, either', async (t) => {
  const { lab, feed, now } = await unknown(t);
  await lab.pass(23 * HOUR + 10 * MINUTE, 10 * MINUTE);
  let sleeps = true;
  feed.confirm = async () => {
    // It is on its way when the lid is closed.
    const { promise, resolve } = Promise.withResolvers<undefined>();
    lab.b.clock.setTimer(1000, () => resolve(undefined));
    await promise;
    if (sleeps) lab.b.clock.set(50 * MINUTE);
    sleeps = false;
    throw new Error('the line was cut');
  };
  await lab.pass(HOUR, 10 * MINUTE);
  assert.equal(sleeps, false);
  assert.deepEqual(now(), WAITS);
  // With the sleep its day would be long over. Without it half an hour is missing.
  await lab.pass(45 * MINUTE, 5 * MINUTE);
  assert.deepEqual(now(), WAITS);
  await lab.pass(3 * HOUR, 10 * MINUTE);
  assert.deepEqual(now(), ENDED);
});

test('source.confirm: without a network nobody is asked, so that time does not count', async (t) => {
  let isOffline = false;
  const { lab, now } = await unknown(t, { isOffline: () => isOffline });
  await lab.pass(20 * HOUR, 10 * MINUTE);
  isOffline = true;
  await lab.pass(3 * DAY, 10 * MINUTE);
  assert.deepEqual(now(), WAITS);
  isOffline = false;
  await lab.pass(3 * HOUR, 10 * MINUTE);
  assert.deepEqual(now(), WAITS);
  await lab.pass(4 * HOUR, 10 * MINUTE);
  assert.deepEqual(now(), ENDED);
});

test('source.confirm: after a restore of old data its day goes on where it was, also when only its beginning was kept', async (t) => {
  const { lab, now } = await unknown(t);
  await lab.pass(5 * HOUR, 10 * MINUTE);
  await lab.b.crash(() => void lab.b.clock.jump(5 * DAY));
  await lab.pass(17 * HOUR, 10 * MINUTE);
  assert.deepEqual(now(), WAITS);
  await lab.b.crash();
  // As a daemon before this one has written it.
  lab.b.tx((x) =>
    x
      .prepare('UPDATE occurrences SET unknown_since = ?, unknown_at = NULL, unknown_tries = NULL')
      .run([lab.b.clock.now() - 9 * DAY]),
  );
  await lab.pass(23 * HOUR, 10 * MINUTE);
  assert.deepEqual(now(), WAITS);
  await lab.pass(3 * HOUR, 10 * MINUTE);
  assert.deepEqual(now(), ENDED);
});

test('source.away: one whose source is away does not end with another that nobody could confirm for a day', async (t) => {
  const { lab, mail, turns } = await switched(t);
  mail.names = (_r, _w, keys) => keys.map((k) => `the mail ${k}`);
  await lab.make(watches('both', { kind: 'group', any: [places, byMail] }));
  await turns(false);
  mail.confirm = () => Promise.reject(new Error('it is out of order'));
  const rows = (member: string) => lab.all('both').filter((o) => o.key.startsWith(member));
  // The first of a firing has the row of all of it: once that is the one of the mail, and once the one that is away.
  for (const [i, n] of ['one', 'two'].entries()) {
    lab.b.tx((x) => {
      for (const key of [`m1:${n}`, `m0:${n}`])
        lab.b.port('fire')(x, id('both'), { key, event: { key }, labels: NO_LABELS });
    });
    assert.equal(lab.all('both').filter((o) => o.state === 'due').length, 1, 'they are one firing');
    await lab.pass(26 * HOUR, 10 * MINUTE);
    assert.ok(rows('m1:').every((o) => o.state === 'failed' && o.reason === 'not_known'));
    assert.deepEqual(
      rows('m0:').map((o) => o.state),
      ['due', 'coalesced'].slice(0, i + 1),
    );
    const told = lab.notices('automation_failed');
    assert.equal(told.length, i + 1);
    assert.match(told.at(-1) ?? '', new RegExp(`Look for yourself: the mail ${n}$`));
  }
  await turns(true);
  await lab.pass(5 * MINUTE, MINUTE);
  const given = lab.scripts.seen.flatMap((j) => j.input.events);
  assert.deepEqual(given, [{ key: 'm0:one' }, { key: 'm0:two' }]);
});

/** Sources that can be taken away between two starts of the daemon, as one behind a switch. */
async function switched(t: TestContext, name: SourceName = 'registered:places') {
  const feed = new Feed();
  const mail = new Feed();
  const sources: Partial<Record<SourceName, TriggerSource>> = { [name]: feed, 'message:mail': mail };
  const lab = await triggersLab(t, sources);
  return {
    ...{ lab, feed, mail },
    turns: async (on: boolean): Promise<void> => {
      if (on) sources[name] = feed;
      else delete sources[name];
      await lab.b.crash();
      await lab.pass(3 * MINUTE, MINUTE);
    },
  };
}

test('source.away: while its source is not there a firing does not run, costs nothing and says nothing, and then goes on', async (t) => {
  const { lab, feed, turns } = await switched(t);
  await lab.make(watches('car', places, { prompt: 'Say when to bring it back.' }));
  let asked = 0;
  feed.confirm = () => {
    asked++;
    return Promise.reject(new Error('it is out of order'));
  };
  feed.add('rental');
  await lab.tell('registered:places');
  assert.deepEqual([asked, lab.states('car')], [1, ['due']]);

  await turns(false);
  await lab.pass(3 * DAY, HOUR);
  assert.deepEqual([asked, feed.looks.length, lab.runs().length, lab.states('car')], [1, 1, 0, ['due']]);
  assert.deepEqual([lab.notices(), lab.stored('car').failures, lab.stored('car').holds], [[], 0, []]);
  const answer = await lab.b.route<{ state: string; why?: string }>('POST /automations/{bot}/{slug}/run', {
    params: { bot: 'primary', slug: 'car' },
    body: { clientOpId: 'op-hand-1' },
  });
  assert.equal(answer.state, 'waits');
  assert.match(answer.why ?? '', /switched off here/);
  assert.equal(lab.runs().length, 0);

  await turns(true);
  assert.ok(asked > 1);
  assert.deepEqual([lab.states('car').at(0), lab.notices()], ['due', []], 'its day begins anew');
  feed.confirm = (_, keys) => Promise.resolve({ keys });
  lab.b.worker.usual = tells('Bring it back by six.');
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([lab.states('car'), lab.runs().length], [['done', 'coalesced'], 1]);
  feed.add('rental:2');
  await lab.tell('registered:places');
  assert.equal(lab.all('car').at(-1)?.key, 'rental:2', 'and its looks go on as well');
});

test('source.away: a run that had not ended is taken back, and begins again once its source is there', async (t) => {
  const { lab, feed, turns } = await switched(t);
  await lab.make(watches('car', places, { prompt: 'Say when to bring it back.' }));
  lab.b.worker.next.push(untilStopped);
  feed.add('rental');
  await lab.tell('registered:places');
  assert.deepEqual(lab.states('car'), ['running']);
  await turns(false);
  await lab.pass(DAY, HOUR);
  assert.deepEqual([lab.states('car'), lab.b.worker.seen.length, lab.notices()], [['due'], 1, []]);
  lab.b.worker.usual = tells('Bring it back by six.');
  await turns(true);
  assert.deepEqual([lab.states('car'), lab.runs().length], [['done'], 2]);
  assert.deepEqual(lab.told('text'), ['Bring it back by six.']);
});

test('source.away: a run that has shown something already goes on, as it would show that twice', async (t) => {
  const { lab, feed, turns } = await switched(t);
  await lab.make(watches('car', places, { prompt: 'Say when to bring it back.' }));
  lab.b.worker.next.push((ctx) => {
    void tells('Bring it back by six.')(ctx);
    return untilStopped(ctx);
  });
  feed.add('rental');
  await lab.tell('registered:places');
  await turns(false);
  assert.deepEqual([lab.states('car'), lab.b.worker.seen.length], [['running'], 2]);
  await turns(true);
  assert.deepEqual([lab.states('car'), lab.runs().length], [['done'], 1]);
  assert.deepEqual(lab.told('text'), ['Bring it back by six.']);
});

test('source.away: one member of a group that is not there keeps no other waiting', async (t) => {
  const { lab, turns } = await switched(t);
  await lab.make(watches('both', { kind: 'group', any: [places, byMail] }));
  await turns(false);
  const fires = (...keys: string[]) =>
    lab.b.tx((x) => {
      for (const key of keys) lab.b.port('fire')(x, id('both'), { key, event: { key }, labels: NO_LABELS });
    });
  // Twenty are one firing. What comes then stands behind it.
  fires(...Array.from({ length: 20 }, (_, i) => `m0:car:${i}`));
  await lab.pass(5 * MINUTE, MINUTE);
  fires('m1:mail');
  await lab.pass(5 * MINUTE, MINUTE);
  assert.equal(lab.all('both').find((o) => o.key === 'm1:mail')?.state, 'nothing_to_do');
  // One that is folded in with them goes on without them.
  await turns(true);
  assert.equal(lab.scripts.seen.length, 2);
  await turns(false);
  fires('m0:late', 'm1:later');
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual(
    lab
      .all('both')
      .slice(-2)
      .map((o) => [o.key, o.state])
      .sort(),
    [
      ['m0:late', 'due'],
      ['m1:later', 'nothing_to_do'],
    ],
  );
  assert.deepEqual(lab.notices(), []);
});

/** Such as brings text of strangers, whose runs have no tools. */
const strangers = registered('github', {});

test('source.answer: the words of a run without tools are one card in the chat of its bot, once, with what they came from', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'registered:github': feed });
  await lab.make(watches('checks', strangers, { prompt: 'Say what failed.' }));
  lab.b.worker.usual = speaks(lab, 'The build of main', 'failed in its second step.');
  const labels = { ...NO_LABELS, private: true, spaces: ['personal'], privateSources: ['somewhere'] };
  feed.add('one', {}, labels);
  const death = dieAt(lab, 1, (point) => point === 'after_occ_settle');
  await lab.tell('registered:github');
  assert.equal(death.where(), 'after_occ_settle');
  await lab.b.crash();
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual(lab.told('text'), ['The build of main\n\nfailed in its second step.']);
  assert.deepEqual([lab.states('checks'), lab.pushes.sent.length], [['done'], 1]);
  assert.deepEqual([lab.stored('checks').results, lab.stored('checks').unread], [1, 1]);
  const [card] = lab.b.read((r) =>
    r.prepare("SELECT thread_id, created_by, labels FROM cards WHERE kind = 'text'").all([]),
  );
  assert.deepEqual([card?.['thread_id'], card?.['created_by']], [lab.stored('checks').threadId, 'engine']);
  const own = JSON.parse(String(card?.['labels'])) as { privateSources: string[]; untrusted: boolean };
  assert.deepEqual([own.privateSources, own.untrusted], [['somewhere'], true]);
});

test('source.away: an answer that was not out yet waits until its source is back', async (t) => {
  const { lab, feed, turns } = await switched(t, 'registered:github');
  await lab.make(watches('checks', strangers, { prompt: 'Say what failed.' }));
  lab.b.worker.usual = speaks(lab, 'The build failed.');
  const death = dieAt(lab, 1, (point) => point === 'before_occ_settle');
  feed.add('one');
  await lab.tell('registered:github');
  assert.equal(death.where(), 'before_occ_settle');

  // The run is over and paid for. Nobody can say yet whether it still holds.
  await turns(false);
  await lab.pass(DAY, HOUR);
  assert.deepEqual([lab.states('checks'), lab.told('text')], [['running'], []]);
  assert.deepEqual([lab.pushes.sent, lab.notices()], [[], []]);
  await turns(true);
  assert.deepEqual([lab.states('checks'), lab.runs().length], [['done'], 1]);
  assert.deepEqual([lab.told('text'), lab.pushes.sent.length], [['The build failed.'], 1]);
});

test('source.answer: without an answer the card says what it was, and what has changed since needs none', async (t) => {
  const feed = new Feed();
  feed.names = (_r, _w, keys) => keys.map((k) => `the check ${k}`);
  const lab = await triggersLab(t, { 'registered:github': feed });
  await lab.make(watches('checks', strangers, { prompt: 'Say what failed.' }));
  const last = () => [lab.all('checks').at(-1)?.state, lab.all('checks').at(-1)?.reason];
  const comes = async (key: string) => {
    feed.add(key);
    await lab.tell('registered:github');
    await lab.pass(MINUTE);
  };
  await comes('empty');
  assert.deepEqual(last(), ['failed', 'no_answer']);
  lab.b.worker.next.push(speaks(lab, '  \n'));
  await comes('blank');
  lab.b.worker.next.push(() => ({ state: 'failed', reason: 'provider_error' }));
  await comes('broken');
  assert.deepEqual(last(), ['failed', 'provider_error']);
  const says = lab.told('text');
  assert.equal(says.length, 3);
  assert.match(says[0] ?? '', /gave no answer\.\n\nLook for yourself: the check empty$/);
  assert.match(says[1] ?? '', /gave no answer\.\n\nLook for yourself: the check blank$/);
  assert.match(says[2] ?? '', /could not finish\.\n\nLook for yourself: the check broken$/);
  // Each has its card, so the third in a row needs no line besides.
  assert.deepEqual(lab.notices('automation_failed'), []);

  feed.holds = (keys, when) => ({ keys: when === 'start' ? keys : [] });
  lab.b.worker.next.push(speaks(lab, 'It failed.'));
  await comes('green');
  assert.deepEqual([last(), lab.told('text').length], [['gated_out', 'changed'], 3]);
});

/** The source can say at the start that it holds, and not any more when the work is over. */
const forgets =
  (kept: readonly string[] = []): Feed['holds'] =>
  (keys, when) =>
    when === 'start' ? { keys } : { keys: keys.filter((k) => kept.includes(k)), unknown: true };

test('source.unknown: what a run wrote goes out only while its cause is known to hold, and the owner is told once', async (t) => {
  const car = new Feed();
  const lab = await triggersLab(t, { 'registered:places': car });
  await lab.make(watches('car', places, { prompt: 'Say when to bring it back.' }));
  const cards = () =>
    lab.b
      .read((r) => r.prepare("SELECT state FROM cards WHERE kind = 'text' ORDER BY id").all([]))
      .map((c) => c['state']);
  const last = () => [lab.all('car').at(-1)?.state, lab.all('car').at(-1)?.reason];
  const deliveries = () =>
    lab.b.read((r) => r.prepare('SELECT count(*) AS n FROM deliveries').get([]))?.['n'];
  lab.b.worker.usual = tells('Bring the car back by six.');
  car.holds = forgets();
  car.add('rental');
  await lab.tell('registered:places');
  assert.deepEqual([last(), cards(), deliveries()], [['failed', 'not_known'], ['superseded'], 0]);
  const pushed = () => lab.pushes.sent.map(({ kind }) => kind);
  assert.deepEqual([pushed(), lab.stored('car').failures], [['automation_failed'], 1]);
  assert.equal(lab.notices('automation_failed').length, 1);
  assert.match(lab.notices('automation_failed').join(), /“On car” has run, but .* was not sent\./);

  // Neither time nor another process pays for it again, tells of it again or lets it out.
  await lab.b.crash();
  car.holds = (keys) => ({ keys });
  await lab.pass(2 * HOUR, 5 * MINUTE);
  assert.deepEqual([lab.runs().length, cards(), deliveries()], [1, ['superseded'], 0]);
  assert.deepEqual([pushed(), lab.notices('automation_failed').length], [['automation_failed'], 1]);

  // It keeps nothing that comes later waiting.
  car.add('rental:2');
  await lab.tell('registered:places');
  assert.deepEqual([last()[0], cards(), lab.pushes.sent.length], ['done', ['superseded', 'open'], 2]);
  assert.equal(lab.stored('car').failures, 0);

  // What is known to be gone needs no word.
  car.holds = (keys, when) => ({ keys: when === 'start' ? keys : [] });
  car.add('rental:3');
  await lab.tell('registered:places');
  assert.deepEqual(last(), ['gated_out', 'changed']);
  assert.equal(lab.notices('automation_failed').length, 1);
});

test('source.unknown: one cause that nobody can vouch for keeps back what was written of several', async (t) => {
  const car = new Feed();
  const lab = await triggersLab(t, { 'registered:places': car });
  await lab.make(watches('car', places, { prompt: 'Say when to bring them back.' }));
  lab.b.worker.usual = tells('Bring both back by six.');
  car.holds = forgets(['one']);
  car.add('one');
  car.add('two');
  await lab.tell('registered:places');
  assert.deepEqual(
    lab.all('car').map((o) => [o.key, o.state, o.reason]),
    [
      ['one', 'failed', 'not_known'],
      ['two', 'coalesced', 'folded'],
    ],
  );
  assert.deepEqual([lab.runs().length, lab.pushes.sent.map(({ kind }) => kind)], [1, ['automation_failed']]);
  assert.equal(lab.notices('automation_failed').length, 1);
});

test('source.unknown: the check before a run that was kept back does not ask for the same run again', async (t) => {
  const car = new Feed();
  const lab = await triggersLab(t, { 'registered:places': car });
  const gate = { language: 'sh', source: 'true' } as const;
  await lab.make(watches('car', places, { prompt: 'Say when to bring it back.', gate }));
  lab.scripts.answer = ({ input }) =>
    input.state === 'six' ? { wake: false } : { wake: true, state: 'six' };
  lab.b.worker.usual = tells('Bring the car back by six.');
  car.holds = forgets();
  car.add('one');
  await lab.tell('registered:places');
  car.holds = (keys) => ({ keys });
  car.add('two');
  await lab.tell('registered:places');
  assert.deepEqual([lab.states('car'), lab.runs().length], [['failed', 'gated_out'], 1]);
});

test('source.unknown: what code found is not told either, and its next look finds it again', async (t) => {
  const car = new Feed();
  const lab = await triggersLab(t, { 'registered:places': car });
  await lab.make(watches('car', places));
  lab.scripts.answer = () => ({ result: 'report', text: 'Your car is due.', state: 'told' });
  car.holds = forgets();
  car.add('one');
  await lab.tell('registered:places');
  await lab.pass(HOUR, 5 * MINUTE);
  const [first] = lab.all('car');
  assert.deepEqual([first?.state, first?.reason, lab.told('text')], ['failed', 'not_known', []]);
  assert.deepEqual([lab.scripts.seen.length, lab.notices('automation_failed').length], [1, 1]);
  car.holds = (keys) => ({ keys });
  car.add('two');
  await lab.tell('registered:places');
  assert.equal(lab.scripts.seen.at(-1)?.input.state, null);
  assert.deepEqual(lab.told('text'), ['Your car is due.']);
});

test('source.unknown: a service that cannot say it before the work is asked again, and nothing begins', async (t) => {
  const car = new Feed();
  const lab = await triggersLab(t, { 'registered:places': car });
  await lab.make(watches('car', places));
  car.confirm = () => Promise.resolve({ keys: [], unknown: true });
  car.add('one');
  await lab.tell('registered:places');
  assert.deepEqual([lab.states('car'), lab.scripts.seen], [['due'], []]);
  car.confirm = (_, keys) => Promise.resolve({ keys });
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([lab.states('car'), lab.scripts.seen.length], [['nothing_to_do'], 1]);
});

test('tracker.current_rows: a row that changed three times during a run is handed over once, as it is now', async (t) => {
  const tracker = new Feed();
  const row = { id: 'rec_1', price: 0 };
  tracker.holds = () => ({ keys: [], events: [{ rows: [{ ...row }], count: 1 }] });
  const lab = await triggersLab(t, { tracker });
  const when = { op: 'updated' } as const;
  await lab.make(
    watches(
      'car',
      { kind: 'tracker', space: 'personal', collection: 'cars', when },
      { prompt: 'Look at it.' },
    ),
  );
  let gate = Promise.withResolvers<undefined>();
  lab.b.worker.usual = async (ctx) => {
    ctx.commit((x) => void ctx.takeInputs(x));
    await gate.promise;
    return { state: 'nothing_to_do' };
  };
  const changes = async (price: number): Promise<void> => {
    row.price = price;
    tracker.add(`r:rec_${price}`, { price });
    await lab.tell('tracker');
  };
  await changes(400);
  for (const price of [390, 380, 370]) await changes(price);
  gate.resolve(undefined);
  gate = Promise.withResolvers();
  gate.resolve(undefined);
  await rest();
  const [first = [], then = [], ...more] = lab.groups('car');
  assert.deepEqual([first.length, then.length, more], [1, 3, []]);
  const given = then[0] === undefined ? '' : lab.givenTo(then[0]);
  assert.match(given, /"price":370/);
  assert.equal(given.match(/"price"/g)?.length, 1, given);
});

test('fold.events: 45 events during a run come in follow-ups of 20, 20 and 5, and each of them is there', async (t) => {
  const mail = new Feed();
  mail.page = 10;
  const lab = await triggersLab(t, { 'message:mail': mail });
  await lab.make(
    watches('mail', byMail, { prompt: 'Sort them.', budget: { perRunMicro: 1, perDayMicro: 100 } }),
  );
  const gate = Promise.withResolvers<undefined>();
  lab.b.worker.usual = async (ctx) => {
    ctx.commit((x) => void ctx.takeInputs(x));
    await gate.promise;
    return { state: 'nothing_to_do' };
  };
  mail.add('m:first');
  await lab.tell('message:mail');
  for (let n = 1; n <= 45; n++) mail.add(`m:${n}:`, { text: 'long '.repeat(400) });
  await lab.tell('message:mail');
  gate.resolve(undefined);
  await lab.pass(10 * MINUTE, MINUTE);
  const groups = lab.groups('mail');
  assert.deepEqual(
    groups.map((g) => g.length),
    [1, 20, 20, 5],
  );
  const keys = groups.slice(1).flatMap((g) => {
    const given = g[0] === undefined ? '' : lab.givenTo(g[0]);
    for (const o of g) assert.ok(given.includes(`"key":"${o.key}"`), `${o.key} is handed over`);
    return g.map((o) => o.key);
  });
  assert.equal(new Set(keys).size, 45);
});

test('events.labels: what comes from outside taints its work, whatever its source says of it', async (t) => {
  const [mail, tracker] = [new Feed(), new Feed()];
  const lab = await triggersLab(t, { 'message:mail': mail, tracker });
  await lab.make(watches('mail', byMail));
  const when = { op: 'updated' } as const;
  await lab.make(watches('car', { kind: 'tracker', space: 'personal', collection: 'cars', when }));
  mail.add('one');
  tracker.add('r:rec_1');
  await lab.tell('message:mail');
  await lab.tell('tracker');
  assert.deepEqual(lab.all('mail')[0]?.labels, {
    ...{ spaces: ['personal'], private: true, untrusted: true, privateSources: [ACCOUNTS.mail] },
  });
  assert.equal(lab.all('car')[0]?.labels?.untrusted, true, 'it went through a script');

  // The account, or the tracker, of another space: neither when it is saved nor when something comes.
  lab.b.tx((x) => x.prepare("UPDATE accounts SET space = 'work' WHERE id = ?").run([ACCOUNTS.mail]));
  assert.throws(() => lab.propose(watches('new', byMail)), /invalid_argument|not one of its space/);
  assert.throws(
    () => lab.propose(watches('new', { kind: 'tracker', space: 'work', collection: 'cars', when })),
    /not one of its space/,
  );
  mail.add('two');
  await lab.tell('message:mail');
  assert.deepEqual(
    lab.all('mail').map((o) => o.key),
    ['one'],
  );
});

test('source.fixtures: an account that needs a sign-in or is paused holds it, and that is no failure', async (t) => {
  const mail = new Feed();
  const lab = await triggersLab(t, { 'message:mail': mail });
  await lab.make(watches('mail', byMail));
  const set = (change: string): void =>
    void lab.b.tx((x) => x.prepare(`UPDATE accounts SET ${change} WHERE id = ?`).run([ACCOUNTS.mail]));
  for (const [change, back] of [
    ["state = 'needs_sign_in'", "state = 'ok'"],
    ['paused = 1', 'paused = 0'],
  ] as const) {
    const looks = mail.looks.length;
    set(change);
    mail.add(change);
    await lab.pass(HOUR, 5 * MINUTE);
    assert.deepEqual(
      lab.stored('mail').holds.map((h) => h.cause),
      [`account:${ACCOUNTS.mail}`],
    );
    assert.deepEqual([mail.looks.length, lab.notices('automation_failed')], [looks, []]);
    set(back);
    lab.b.tx((x) => lab.b.port('accountHolds').release(x, ACCOUNTS.mail));
    await rest();
    assert.equal(lab.all('mail').at(-1)?.key, change, 'what came meanwhile is found at once');
  }
});

test('watch.failures: the third is told once, it asks less often and goes on by itself, and says when it works again', async (t) => {
  const mail = new Feed();
  const lab = await triggersLab(t, { 'message:mail': mail });
  await lab.make(watches('mail', byMail));
  mail.add('one');
  mail.fails = () => new Error('it is out of order');
  await lab.pass(20 * MINUTE, MINUTE);
  assert.deepEqual(
    [mail.looks.length, lab.notices('automation_failed').length],
    [3, 1],
    'after 5, 10 and 20',
  );
  await lab.pass(DAY, 5 * MINUTE);
  await lab.b.crash();
  await lab.pass(DAY, 5 * MINUTE);
  const { length } = mail.looks;
  assert.ok(length >= 45 && length <= 55, `${length} looks in two days`);
  const told = () => ['automation_failed', 'automation_source_well'].map((c) => lab.notices(c).length);
  assert.deepEqual([lab.stored('mail').holds, told()], [[], [1, 0]]);
  mail.fails = null;
  await lab.pass(65 * MINUTE, 5 * MINUTE);
  assert.deepEqual(
    lab.all('mail').map((o) => o.key),
    ['one'],
    'nothing is lost, and nobody had to do anything',
  );
  assert.deepEqual(told(), [1, 1]);
  await lab.pass(HOUR, 5 * MINUTE);
  assert.deepEqual(told(), [1, 1], 'each is said once');
  mail.fails = () => new Error('it is out of order');
  await lab.pass(HOUR, MINUTE);
  assert.deepEqual(told(), [2, 1], 'and again when it begins anew');
});

test('watch.place: a pause, a hold and a crash lose nothing, and an answer from before counts no more', async (t) => {
  const mail = new Feed();
  mail.every = null;
  const lab = await triggersLab(t, { 'message:mail': mail });
  await lab.make(watches('mail', byMail));
  const keys = () => lab.all('mail').map((o) => o.key);

  await lab.b.port('engine').pause('dev_1');
  mail.add('paused');
  await lab.tell('message:mail');
  await lab.pass(HOUR);
  assert.deepEqual([mail.looks, keys()], [[], []]);
  await lab.b.port('engine').resume('dev_1');
  await rest();
  assert.deepEqual(keys(), ['paused']);

  lab.b.tx((x) => lab.b.port('holds').add(x, id('mail'), 'owner'));
  mail.add('held');
  await lab.tell('message:mail');
  lab.b.tx((x) => lab.b.port('holds').end(x, id('mail'), 'owner'));
  await rest();
  assert.deepEqual(keys(), ['paused', 'held']);

  // Told to a process that died before it looked. Of two in one moment nobody could say which came first.
  await lab.pass(1000);
  mail.add('crash');
  await lab.b.crash();
  await rest();
  assert.deepEqual(keys(), ['paused', 'held', 'crash']);

  // Switched off and on while a look is at work: that one began with a place that is none any more.
  const gate = Promise.withResolvers<undefined>();
  mail.gate = gate.promise;
  mail.add('before');
  await lab.tell('message:mail');
  lab.b.tx((x) => lab.versions.disable(x, id('mail')));
  const digest = lab.stored('mail').approvedDigest ?? '';
  lab.b.tx((x) => lab.versions.enableAgain(x, id('mail'), digest));
  mail.gate = null;
  gate.resolve(undefined);
  await rest();
  assert.deepEqual(keys(), ['paused', 'held', 'crash']);

  // After a restore it begins with what comes then.
  lab.b.tx((x) => lab.b.port('holds').add(x, 'all', 'restore'));
  mail.add('since the backup');
  lab.b.tx((x) => lab.b.port('holds').end(x, 'all', 'restore'));
  await rest();
  mail.add('after');
  await lab.tell('message:mail');
  assert.deepEqual(keys(), ['paused', 'held', 'crash', 'after']);

  // A purge took what it had kept.
  lab.b.tx((x) => x.prepare('UPDATE watches SET state = NULL').run([]));
  await lab.tell('message:mail');
  mail.add('anew');
  await lab.tell('message:mail');
  assert.deepEqual(keys(), ['paused', 'held', 'crash', 'after', 'anew']);
});

test('watch.right: one that is not as the owner allowed it is told once, looks at nothing, and goes on where it was', async (t) => {
  const mail = new Feed();
  const lab = await triggersLab(t, { 'message:mail': mail });
  await lab.make(watches('mail', byMail));
  const path = 'bots/primary/automations/mail/automation.json';
  const old = lab.b.onDisk(path) ?? '';
  lab.b.write(path, old.replace('nothing', 'something'));
  mail.add('one');
  await lab.pass(2 * HOUR, 5 * MINUTE);
  assert.deepEqual([mail.looks, lab.states('mail')], [[], []]);
  assert.equal(lab.notices('automation_changed').length, 1);
  lab.b.write(path, old);
  await lab.pass(15 * MINUTE, 5 * MINUTE);
  assert.deepEqual(
    lab.all('mail').map((o) => o.key),
    ['one'],
  );
});

test('watch.late: a source that never answers is cut off, and holds up no other', async (t) => {
  const never = new Feed();
  const signals: AbortSignal[] = [];
  never.poll = (w: Watch, _state: Json | null, signal?: AbortSignal): Promise<Look> => {
    never.looks.push(w.slug);
    if (signal) signals.push(signal);
    return new Promise(() => undefined);
  };
  const mail = new Feed();
  const lab = await triggersLab(t, { 'message:mail': mail, 'message:slack': never });
  await lab.make(watches('slack', bySlack));
  await lab.make(watches('mail', byMail));
  mail.add('one');
  await lab.pass(5 * MINUTE);
  assert.deepEqual([never.looks.length, lab.states('mail')], [1, ['nothing_to_do']]);
  assert.equal(signals[0]?.aborted, false);
  await lab.pass(MINUTE);
  assert.equal(signals[0]?.aborted, true, 'nobody waits for it, so it may not go on either');
  await lab.pass(5 * MINUTE, MINUTE);
  assert.equal(never.looks.length, 2, 'after a minute it is given up, and asked again later');
});

test('watch.tells: what a source has to say comes with its state, once, and starts nothing', async (t) => {
  let looks = 0;
  const lab = await triggersLab(t, {
    'message:mail': {
      everyMinutes: () => 5,
      poll() {
        looks++;
        const tells = looks === 2 ? ['One list cannot be seen.', 'Another waits.'] : [];
        return Promise.resolve({ firings: [], state: looks, tells });
      },
    },
  });
  await lab.make(watches('mail', byMail));
  await lab.pass(20 * MINUTE, 5 * MINUTE);
  assert.ok(looks > 2);
  assert.deepEqual([lab.all('mail'), lab.runs().length, lab.pushes.sent.length], [[], 0, 0]);
  const told = lab.notices('automation_source');
  assert.deepEqual(told.toSorted(), ['Another waits.', 'One list cannot be seen.']);
});

test('watch.state: whatever a source keeps comes back as it was', async (t) => {
  const seen: (Json | null)[] = [];
  const own = new Feed();
  const lab = await triggersLab(t, {
    'message:mail': {
      everyMinutes: () => 5,
      poll(_, state) {
        seen.push(state);
        return Promise.resolve({ firings: [], state: { after: [seen.length, 'é"'], more: null } });
      },
    },
    'message:slack': own,
  });
  await lab.make(watches('mail', byMail));
  await lab.pass(5 * MINUTE);
  assert.deepEqual(
    seen,
    [null, { after: [1, 'é"'], more: null }],
    'one that has no beginning is asked at once',
  );
  // Switched off with its file, it leaves nothing.
  lab.b.tx((x) => lab.versions.remove(x, id('mail'), { bot: 'primary', by: 'owner', labels: NO_LABELS }));
  assert.equal(lab.b.read((r) => r.prepare('SELECT count(*) AS n FROM watches').get([]))?.['n'], 0);
});

test('events.one_talk: a message whose source names its conversation has nothing else of the account with it', async (t) => {
  const [mail, places] = [new Feed(), new Feed()];
  const lab = await triggersLab(t, { 'message:mail': mail, 'registered:places': places });
  await lab.make(watches('mail', byMail));
  await lab.make(watches('mine', placesWith({ account: ACCOUNTS.mail })));
  const from = (...privateSources: string[]) => ({ ...NO_LABELS, private: true, privateSources });
  const talk = `${ACCOUNTS.mail}/t-1`;
  const given = [
    [talk],
    // Something beside it, another account whose name begins alike, or nothing said: then it is the whole account.
    [talk, 'tracker:cars'],
    [`${ACCOUNTS.mail}0/t-1`],
    [ACCOUNTS.mail],
    [],
  ];
  for (const [n, sources] of given.entries()) {
    mail.add(`m${n}`, {}, from(...sources));
    await lab.tell('message:mail');
  }
  const whole = (...more: string[]): string[] => [...more, ACCOUNTS.mail].toSorted();
  assert.deepEqual(
    lab.all('mail').map((o) => [o.labels?.untrusted, o.labels?.private, o.labels?.privateSources.toSorted()]),
    [[talk], whole(talk, 'tracker:cars'), whole(`${ACCOUNTS.mail}0/t-1`), whole(), whole()].map((of) => [
      ...[true, true],
      of,
    ]),
  );
  // Only of a message: whatever else is of an account has the account.
  places.add('one', {}, from(talk));
  await lab.tell('registered:places');
  assert.deepEqual(lab.all('mine')[0]?.labels?.privateSources.toSorted(), whole(talk));
});
