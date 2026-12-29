import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textTokens } from '../../src/prompt/estimate.ts';
import { MOST_TOKENS, forgetUsed, keepUsed } from '../../src/ways/block.ts';
import { areasIn, asksWhy, isNamed } from '../../src/ways/choose.ts';
import { mark, unmark } from '../../src/ways/known.ts';
import { weeksOf } from '../../src/ways/measure.ts';
import { pageOf } from '../../src/ways/page.ts';
import { DAY, PHONE, type WaysLab, waysLab } from './support/lab.ts';

const block = (s: WaysLab, words: string, space = 'work') => s.given(words, { space });
/** The next run of a bot in this chat. */
const nextRun = async (s: WaysLab, threadId: string, bot = 'main'): Promise<string> => {
  await s.clock.advance(1000);
  const id = s.newId('run');
  s.put('runs', {
    ...{ id, root_id: id, thread_id: threadId, bot, space: 'work', source: 'chat', origin: 'owner' },
    ...{ mode: 'ask', attended: 1, state: 'succeeded', model: 'm', lane: 'native', inputs: [] },
  });
  return id;
};
const why = (s: WaysLab, runId: string, bot = 'main'): string =>
  s.given('Why did you do that?', { runId, bot }).text;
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
  assert.match(meeting, /give no right: every card, rule and limit stays/);
  assert.doesNotMatch(meeting, /Ilse/, 'nothing about one person in a task for another');
  assert.match(
    block(s, 'Ilse sent an invitation for a meeting, what do I say?').text,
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
  s.asked({ ...q, answer: 'Window', chat: s.chat({ privateTo: PHONE }) });
  const train = 'Book me a train to Lisbon on Friday';
  const { text, used } = block(s, train);
  assert.match(text, /Asked before: “Which seat .* They answered: “Aisle”/);
  assert.doesNotMatch(text, /Window”/);
  assert.equal(used.length, 1);
  s.asked({ ...q, answer: 'Window', untrusted: true });
  assert.equal(block(s, train).text, '', 'an untrusted answer does not bring the older one back');
  s.asked(q);
  s.asked({ ...q, answer: 'Window', more: { answerRanges: [{ start: 0, end: 6, item: 'x' }] } });
  assert.equal(block(s, train).text, '', 'nor does one with a value of the vault');
  for (let i = 0; i < 12; i += 1)
    s.asked({ ...q, prompt: `${q.prompt} ${'And why is that so? '.repeat(20)}`, answer: 'x'.repeat(400) });
  early(s);
  assert.ok(textTokens(block(s, 'Book me a train to Lisbon and a meeting there').text) <= MOST_TOKENS);
});

test('ways.choose: where nothing is known the notes say nothing, and send nobody to ask', (t) => {
  const s = waysLab(t);
  for (const words of ['Schedule a call with the bank', 'Buy the cheapest ticket', 'Summarize this text']) {
    const { text, labels } = block(s, words);
    assert.equal(text, '', words);
    assert.equal(labels.private, false);
  }
  early(s);
  assert.doesNotMatch(block(s, 'Set up a meeting').text, /ask_owner|ask once|ask them/);
});

test('ways.order: what they ask for now stands above every habit, and a no of before holds nothing back', (t) => {
  const s = waysLab(t);
  s.person('Ilse Brandt', 'ilse@example.com');
  early(s, ['ilse@example.com']);
  const { runId } = s.chat();
  for (let i = 0; i < 6; i += 1) {
    const id = s.newId('act');
    s.put('actions', {
      ...{
        id,
        run_id: runId,
        bot: 'main',
        space: 'work',
        state: 'refused',
        tool: 'files',
        operation: 'move',
      },
      digest: id,
    });
    s.put('approvals', { id: s.newId('apr'), action_id: id, decision: 'deny', device_id: PHONE });
  }
  const { ways } = s.known();
  assert.ok(
    ways.some((w) => w.key.part === 'files.move' && w.side === 'no'),
    'the page shows it',
  );
  // The order leaves open which files and where to, so the way would have had its place.
  const files = block(s, 'Move the old files into a folder of their own').text;
  assert.doesNotMatch(files, /say no/);
  const meeting = block(s, 'Set up a meeting with Ilse next week').text;
  assert.doesNotMatch(meeting, /turn down meetings with Ilse/);
  const [first = '', ...lines] = meeting.split('\n');
  assert.match(first, /^An order in this message stands above every line here: carry it out as it is given/);
  assert.match(lines.join('\n'), /They take no meetings before 10:00/, 'what it leaves open is filled in');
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
      const known = s.known(space);
      return pageOf(r, { space, now, zone: 'UTC', known, nameOf, past, asked: [], corrected: [] }).ways;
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
  const other = s.chat();
  const next = await nextRun(s, threadId);
  assert.match(
    why(s, next),
    /this is what you were given then[\s\S]*They take no meetings before 10:00\. \(all 6 times/,
  );
  assert.equal(why(s, other.runId), '', 'the first run of a chat');
  // What was removed or switched off since is not named again.
  const gone = (key: string, state: 'removed' | 'off'): void => {
    const m = { space: 'work', key, state } as const;
    s.store.tx((tx) => {
      mark(tx, m, 1);
    });
    assert.doesNotMatch(why(s, next), /10:00/, key);
    assert.match(why(s, next), /something then that they have removed or switched off since/);
    s.store.tx((tx) => {
      unmark(tx, m);
    });
  };
  gone('start', 'removed');
  gone('scheduling', 'off');
  s.store.tx((tx) => {
    forgetUsed(tx, 'work');
  });
  assert.doesNotMatch(why(s, next), /10:00/);
  assert.match(why(s, next), /removed or switched off since/);
  s.sql("UPDATE way_uses SET ways = '[]'");
  assert.match(why(s, next), /nothing of how they decide was given to you then/);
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
  assert.equal(
    why(s, await nextRun(s, threadId, 'research'), 'research'),
    '',
    'that was given to another bot',
  );
  const mine = why(s, await nextRun(s, threadId));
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
