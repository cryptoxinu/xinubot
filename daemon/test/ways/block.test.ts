import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textTokens } from '../../src/prompt/estimate.ts';
import { MOST_TOKENS, blockOf, keepUsed, whyOf } from '../../src/ways/block.ts';
import { areasIn, asksWhy, chosen, isNamed } from '../../src/ways/choose.ts';
import { earlierOf } from '../../src/ways/earlier.ts';
import { mark } from '../../src/ways/known.ts';
import { weeksOf } from '../../src/ways/measure.ts';
import { pageOf } from '../../src/ways/page.ts';
import { DAY, PHONE, type WaysLab, waysLab } from './support/lab.ts';

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);
const block = (s: WaysLab, words: string, space = 'work') =>
  s.look((r, look, nameOf) => {
    const earlier = earlierOf(r, { words, space, bot: 'main', now: look.now });
    return blockOf(
      { words, items: chosen(words, s.known(space), nameOf), earlier, asksOnce: true },
      nameOf,
      dayOf,
    );
  }, space);
const early = (s: WaysLab, who: string[] = []): void => {
  for (let i = 0; i < 6; i += 1) {
    s.event({ at: `2026-01-0${6 + (i % 3)}T09:00`, decision: 'deny', daysAgo: i, with: who });
    s.event({ at: `2026-01-0${6 + (i % 3)}T10:00`, decision: 'once', daysAgo: i });
  }
};

test('ways.choose: only what the task is about, and a person only when they are named', (t) => {
  const s = waysLab(t);
  s.person('Ilse Brandt', 'ilse@example.com');
  early(s, ['ilse@example.com']);
  const meeting = block(s, 'Set up a meeting with Omar next week').text;
  assert.match(meeting, /They take no meetings before 10:00\. \(all 6 times, last on /);
  assert.match(meeting, /gives no right: every card, rule and limit stays/);
  assert.doesNotMatch(meeting, /Ilse/, 'nothing about one person in a task for another');
  assert.match(
    block(s, 'Set up a meeting with Ilse next week').text,
    /They turn down meetings with Ilse Brandt/,
  );
  assert.equal(block(s, 'What is the capital of Peru?').text, '');
  assert.doesNotMatch(block(s, 'Set up a meeting', 'personal').text, /10:00/, 'another space');
  assert.ok(isNamed('ask Ilse about it', 'Ilse Brandt'));
  assert.ok(!isNamed('a will and an al fresco lunch', 'Al Ng') && !isNamed('Ilsebill came', 'Ilse Brandt'));
  assert.deepEqual(areasIn('Buy the cheapest ticket'), ['spending', 'asking']);
});

test('ways.choose: what was asked and put right before comes along, nothing from outside, and it stays small', (t) => {
  const s = waysLab(t);
  const q = {
    prompt: 'Which seat do you want on the train to Lisbon?',
    options: ['Window', 'Aisle'],
    answer: 'Aisle',
  };
  s.asked(q);
  s.asked({ ...q, answer: 'Window', untrusted: true });
  s.asked({ ...q, answer: 'Window', chat: s.chat({ privateTo: PHONE }) });
  s.asked({ ...q, answer: 'Window', more: { answerRanges: [{ start: 0, end: 6, item: 'x' }] } });
  const { text, used } = block(s, 'Book me a train to Lisbon on Friday');
  assert.match(text, /Asked before: “Which seat .* They answered: “Aisle”/);
  assert.doesNotMatch(text, /Window”/);
  assert.equal(used.length, 1);
  for (let i = 0; i < 12; i += 1)
    s.asked({ ...q, prompt: `${q.prompt} ${'And why is that so? '.repeat(20)}`, answer: 'x'.repeat(400) });
  early(s);
  assert.ok(textTokens(block(s, 'Book me a train to Lisbon and a meeting there').text) <= MOST_TOKENS);
});

test('ways.choose: where nothing is known it asks once, and only in what such a thing decides', (t) => {
  const s = waysLab(t);
  assert.match(block(s, 'Schedule a call with the bank').text, /ask once with ask_owner/);
  assert.equal(block(s, 'Summarize this text').text, '');
});

test('ways.risk: a risk that the owner knows stands on the page, also of an area that is off, and in no run', (t) => {
  const s = waysLab(t);
  s.keep({
    ...{ kind: 'preference', subject: 'owner', predicate: 'way/risk:account.scrape_prices' },
    value: 'The service can close the account, and I know it: scrape prices',
  });
  const rows = (space = 'work') =>
    s.look((r, { now }, nameOf) => {
      const past = { hasMail: false, isRunning: false };
      return pageOf(r, { space, now, zone: 'UTC', known: s.known(space), nameOf, past }).ways;
    }, space);
  const [row] = rows();
  assert.deepEqual([row?.key, row?.area, row?.sure], ['risk:account.scrape_prices', 'asking', 'sure']);
  assert.equal(
    row?.text,
    'You know the risk of “scrape prices”, and it is not brought up again: the service can close the account.',
  );
  assert.doesNotMatch(block(s, 'Schedule a call and scrape prices of the shop').text, /close the account/);
  s.store.tx((tx) => {
    mark(tx, { space: 'work', key: 'asking', state: 'off' }, 1);
  });
  assert.equal(rows().length, 1, 'it holds all the same, so it stays in sight');
  assert.deepEqual(rows('personal'), []);
});

test('ways.why: the reason is what the run before was given, and never one from another chat', async (t) => {
  const s = waysLab(t);
  early(s);
  const { threadId, runId } = s.chat();
  s.store.tx((tx) => {
    keepUsed(tx, runId, 'work', block(s, 'Set up a meeting').used, s.clock.now());
  });
  await s.clock.advance(1000);
  const next = s.newId('run');
  const other = s.chat();
  s.put('runs', {
    ...{
      id: next,
      root_id: next,
      thread_id: threadId,
      bot: 'main',
      space: 'work',
      source: 'chat',
      origin: 'owner',
    },
    ...{ mode: 'ask', attended: 1, state: 'running', model: 'm', lane: 'native', inputs: [] },
  });
  const why = (id: string): string => s.look((r, _, nameOf) => whyOf(r, id, nameOf, dayOf).text);
  assert.match(
    why(next),
    /this is what you were given then[\s\S]*They take no meetings before 10:00\. \(all 6 times/,
  );
  assert.equal(why(other.runId), '', 'the first run of a chat');
  s.sql("UPDATE way_uses SET ways = '[]'");
  assert.match(why(next), /nothing of how they decide was given to you then/);
  for (const w of ['Why did you do it this way?', 'why 10 and not 9? How come?', 'Why this train?'])
    assert.ok(asksWhy(w), w);
  for (const w of ['Tell Ilse why we moved', 'Find out why the build fails']) assert.ok(!asksWhy(w), w);
});

test('ways.why: a bot names neither what another bot was given nor a fact that is kept from it', async (t) => {
  const s = waysLab(t);
  const fact = (n: number, predicate: string, value: string, knownTo: string[] | null): string => {
    const id = s.newId('fct');
    s.put('facts', {
      ...{ id, n, kind: 'preference', scope: 'space:work', space: 'work', subject: 'owner', origin: 'owner' },
      ...{ predicate, value, valid_from: s.clock.now(), sensitivity: 'normal', known_by: 'owner' },
      known_to: knownTo,
    });
    return id;
  };
  const open = fact(1, 'way/start', 'I take no meetings before 11:00', null);
  const kept = fact(2, 'way/end', 'I take no meetings after 17:00', ['research']);
  const { threadId, runId } = s.chat();
  s.store.tx((tx) => {
    const used = [
      { k: 'start', f: open },
      { k: 'end', f: kept },
    ];
    keepUsed(tx, runId, 'work', used, s.clock.now());
  });
  const why = async (bot: string): Promise<string> => {
    await s.clock.advance(1000);
    const id = s.newId('run');
    s.put('runs', {
      ...{ id, root_id: id, thread_id: threadId, bot, space: 'work', source: 'chat', origin: 'owner' },
      ...{ mode: 'ask', attended: 1, state: 'succeeded', model: 'm', lane: 'native', inputs: [] },
    });
    return s.look((r, _, nameOf) => whyOf(r, id, nameOf, dayOf).text);
  };
  assert.equal(await why('research'), '', 'that was given to another bot');
  const mine = await why('main');
  assert.match(mine, /They said: “I take no meetings before 11:00”/);
  assert.doesNotMatch(mine, /17:00/);
});

test('ways.measure: drafts, suggestions and questions of each week, counted once', (t) => {
  const s = waysLab(t);
  const q = { prompt: 'Which seat do you want on the train?', answer: 'Aisle' };
  s.asked({ ...q, daysAgo: 60 });
  s.asked({ ...q, daysAgo: 0 });
  s.asked({ prompt: 'Whom shall I invite to dinner?', daysAgo: 0 });
  for (const [state, daysAgo] of [
    ['accepted', 0],
    ['rejected', 0],
    ['accepted', 7],
  ] as const) {
    const { threadId } = s.chat();
    const proposal = s.newId('prp');
    const at = s.clock.now() - daysAgo * DAY;
    s.put('proposals', {
      ...{ id: proposal, kind: 'skill', state, decided_by: PHONE, origin: 'agent' },
      diff: 'x',
    });
    s.put('cards', {
      ...{
        id: s.newId('crd'),
        thread_id: threadId,
        kind: 'proposal',
        state: 'resolved',
        created_by: 'engine',
      },
      ...{ body: { proposalId: proposal, diff: 'x' }, resolved_by: PHONE, resolved_at: at, created_at: at },
    });
  }
  const weeks = s.look((r, { now }) => weeksOf(r, { space: 'work', now, zone: 'UTC' }));
  assert.equal(weeks.length, 8);
  const [before, last] = weeks.slice(-2);
  assert.deepEqual([last?.asked, last?.askedTwice, last?.suggested, last?.accepted], [2, 1, 2, 1]);
  assert.deepEqual([before?.suggested, before?.accepted], [1, 1]);
});
