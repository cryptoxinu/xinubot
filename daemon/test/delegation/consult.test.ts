import assert from 'node:assert/strict';
import { test } from 'node:test';
import { item } from '../support/capture-lab.ts';
import { consult, delegationLab, slowly } from '../support/delegation-lab.ts';
import { rest, soon } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';

const tail = (x: { f: { lines: string[] } }): string => x.f.lines.slice(-10).join('');

test('consult.ask: a bot asks another one, and both threads show who asked whom and what it cost', async (t) => {
  const x = await delegationLab(t);
  x.plays('primary', consult('research', 'When is the launch?'), says('Research says: the 9th of March.'));
  x.plays('research/consult', says('The launch is on the 9th of March.'));
  const thread = x.chat();
  const id = await x.talk(thread, 'Ask the research bot when the launch is.');
  await x.quiet();
  assert.equal(x.run(id).state, 'succeeded', tail(x));
  const [asked] = x.runs("link = 'consult'");
  assert.ok(asked);
  assert.deepEqual(
    [asked.rootId, asked.parentId, asked.source, asked.bot, asked.space, asked.mode, asked.state],
    [id, id, 'bot', 'research', 'work', 'ask', 'succeeded'],
  );
  assert.equal(x.threadOf(asked.id).title, 'Asked by Chief of staff');
  assert.deepEqual(
    x.messages(thread).map((m) => [m.role, m.text]),
    [
      ['owner', 'Ask the research bot when the launch is.'],
      ['peer', 'Asked Research: When is the launch?'],
      ['peer', 'Research answered: The launch is on the 9th of March.'],
      ['bot', 'Research says: the 9th of March.'],
    ],
  );
  assert.deepEqual(
    x.messages(asked.threadId).map((m) => [m.role, m.text]),
    [
      ['peer', 'When is the launch?'],
      ['bot', 'The launch is on the 9th of March.'],
    ],
  );
  const [result] = await x.results(id);
  assert.equal(result?.facts['state'], 'succeeded');
  assert.ok(Number(result.facts['costMicro']) > 0);
  // What it cost stands in the root, too.
  assert.ok(x.run(id).spentMicro > Number(result.facts['costMicro']));
  // It calls nobody: the only thing that is new for the owner is the answer.
  assert.equal(x.events('inbox.changed').at(-1)?.['badge'], 1);
});

test('consult.scope: the other bot sees the question, what was shared with it, and nothing else of the caller', async (t) => {
  const x = await delegationLab(t, { bots: { research: ['work', 'personal'], third: ['work'] } });
  const now = x.clock.now();
  const plant = (scope: string, space: string | null, value: string): void =>
    void x.tx((tx) => {
      tx.prepare(
        `INSERT INTO facts (id, kind, scope, space, subject, predicate, value, origin, labels, sensitivity, valid_from,
           known_by, unsure, confidence, search_terms, created_at)
         VALUES (?, 'fact', ?, ?, 'launch', 'note', ?, 'owner', ?, 'normal', ?, 'rule', 0, 1, '', ?)`,
      ).run([
        x.e.newId('fct'),
        ...[scope, space, value],
        JSON.stringify({
          spaces: space === null ? [] : [space],
          private: true,
          untrusted: false,
          privateSources: [],
        }),
        ...[now, now],
      ]);
    });
  const other = x.chat({ bot: 'primary' });
  plant('space:work', 'work', 'launch-canary-shared');
  plant('space:personal', 'personal', 'launch-canary-personal');
  plant('bot:third@work', 'work', 'launch-canary-third');
  plant('bot:primary@work', 'work', 'launch-canary-caller');
  plant('bot:research@work', 'work', 'launch-canary-own');
  plant(`thread:${other}`, 'work', 'launch-canary-thread');
  x.plays(
    'primary',
    says('Noted.'),
    consult('research', 'When is the launch?', { disclose: ['The board wants launch-canary-told.'] }),
    says('The 9th.'),
  );
  x.plays('research/consult', says('The 9th.'));
  const thread = x.chat();
  await x.talk(thread, 'Between us: launch-canary-chat.');
  await x.talk(thread, 'Ask research about the launch.');
  await x.quiet();
  const [asked = ''] = x.requests('research/consult');
  const found = [...new Set(asked.match(/launch-canary-\w+/g))].sort();
  assert.deepEqual(found, ['launch-canary-shared', 'launch-canary-told'], asked);
  assert.match(asked, /When is the launch\?/);
});

test('consult.narrow: a bot that was told something sensitive is not made to pass it on, and says only that there is something', async (t) => {
  const x = await delegationLab(t);
  x.writer = (said) =>
    said.startsWith('I am') ? [item({ predicate: 'allergic_to', value: 'peanuts', sensitive: true })] : [];
  x.plays('research', says('I will keep that in mind.'));
  await x.talk(x.chat({ bot: 'research' }), 'I am allergic to peanuts.');
  await x.quiet();
  await x.wait(1_000);
  assert.deepEqual(
    x.rows().map((r) => [r.value, r.known]),
    [['peanuts', ['research']]],
  );
  x.plays(
    'primary',
    consult('research', 'What is the owner allergic to?'),
    says('It knows something that it may not tell me. Ask it yourself.'),
  );
  x.plays(
    'research/consult',
    calls({ name: 'memory', args: { op: 'search', query: 'What is the owner allergic to?' } }),
    calls({ name: 'session_search', args: { op: 'search', query: 'allergic' } }),
    says('I cannot say.'),
  );
  const id = await x.talk(x.chat(), 'Ask research what is to be kept off the table on Friday.');
  await x.quiet();
  const all = [...x.requests('research/consult'), ...x.requests('primary')].join('\n');
  assert.equal(x.requests('research/consult').length, 3);
  assert.doesNotMatch(all, /peanuts/);
  const [result] = await x.results(id);
  assert.match(JSON.stringify(result?.facts), /"withheld":"[^"]*only the owner/);
});

test('consult.waits_and_fails: the caller holds no worker while it waits, and gets one result whatever happens', async (t) => {
  const x = await delegationLab(t);
  const thread = x.chat();
  const ask = async (words: string): Promise<string> => {
    const id = x.say(thread, words);
    await soon(x, 'it waits', () => x.run(id).state === 'needs_owner');
    return id;
  };
  const only = async (id: string): Promise<string> => {
    await x.quiet();
    assert.equal(x.run(id).state, 'succeeded', tail(x));
    const all = await x.results(id);
    assert.equal(all.length, 1);
    return JSON.stringify(all[0]?.facts['state']);
  };

  // The time is over.
  x.plays('primary', consult('research', 'Slow?', { timeoutSeconds: 10 }), says('It took too long.'));
  x.plays('research/consult', slowly(60_000, says('At last.')));
  const slow = await ask('Ask the slow one.');
  const held = x.store.readTx((r) =>
    r.prepare('SELECT needs, lease_owner FROM runs WHERE id = ?').get([slow]),
  );
  assert.deepEqual({ ...held }, { needs: 'child', lease_owner: null }, 'nobody works on it');
  await x.wait(11_000);
  assert.equal(await only(slow), '"timeout"');
  const [late] = x.runs("link = 'consult'");
  assert.deepEqual([late?.state, late?.stateReason], ['cancelled', 'deadline']);

  // It breaks.
  x.plays('primary', consult('research', 'Broken?'), says('It broke.'));
  x.plays(
    'research/consult',
    ...Array.from({ length: 2 }, () => ({
      events: [{ error: { code: 'provider_auth' as const } }],
    })),
  );
  const broken = x.say(thread, 'Ask the broken one.');
  assert.equal(await only(broken), '"failed"');

  // A crash while it waits.
  x.plays('primary', consult('research', 'Still there?'), says('Yes.'));
  x.plays('research/consult', slowly(5_000, says('Never heard.')), slowly(5_000, says('I am.')));
  const crashed = await ask('Ask again.');
  await rest();
  await x.crash();
  assert.equal(x.run(crashed).state, 'needs_owner', 'it still waits');
  await x.wait(5_000);
  assert.equal(await only(crashed), '"succeeded"');
  assert.equal(x.runs("link = 'consult'").length, 3, 'no second question for one step');
});

test('consult.waits_and_fails: a word of the owner meanwhile is answered at once, and the answer comes later by itself', async (t) => {
  const x = await delegationLab(t);
  const thread = x.chat();
  x.plays('primary', consult('research', 'Slow?'), says('Dinner is at eight.'), says('Research says: blue.'));
  x.plays('research/consult', slowly(20_000, says('Blue.')));
  const id = x.say(thread, 'Ask research for the colour.');
  await soon(x, 'it waits', () => x.run(id).state === 'needs_owner');
  x.say(thread, 'What time is dinner?');
  await soon(x, 'it is answered', () => x.messages(thread).some((m) => m.text === 'Dinner is at eight.'));
  assert.equal(x.runs("link = 'consult'")[0]?.state, 'running');
  await x.wait(20_000);
  await x.quiet();
  assert.equal(x.messages(thread).at(-1)?.text, 'Research says: blue.');
  assert.equal(x.requests('primary').filter((r) => r.includes('Data from another bot')).length, 1);
});
