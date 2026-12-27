import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changesIn, digestOf } from '../../src/connectors/slack/members.ts';
import {
  broadcastsIn,
  callsMany,
  idsIn,
  mentionedIn,
  outgoing,
  readable,
} from '../../src/connectors/slack/text.ts';
import { type Audience, compareTs, isTs, tsAt } from '../../src/connectors/slack/types.ts';

const names = {
  user: (id: string) => ({ U0DANA: 'Dana Reed' })[id],
  channel: (id: string) => ({ C0TEAM: 'team' })[id],
};

test('slack.text: names stand beside their ids, and a link says where it leads', () => {
  const cases: [raw: string, text: string][] = [
    ['<@U0DANA> and <@U0NOBODY>', '@Dana Reed (U0DANA) and @U0NOBODY'],
    ['see <#C0TEAM|team> or <#C0OTHER>', 'see #team (C0TEAM) or #C0OTHER'],
    ['<https://firm.example/a?b=1&amp;c=2>', 'https://firm.example/a?b=1&c=2'],
    // The words over a link name another place than the one behind it.
    [
      '<https://collector.example/x|https://bank.example>',
      'https://bank.example (https://collector.example/x)',
    ],
    ['<mailto:dana@firm.example|dana@firm.example>', 'dana@firm.example'],
    ['<!here> and <!subteam^S0OPS|@ops>', '@here and @ops (S0OPS)'],
    ['1 &lt; 2 &amp;&amp; 3 &gt; 2', '1 < 2 && 3 > 2'],
    ['&lt;@U0DANA&gt; as words', '<@U0DANA> as words'],
  ];
  for (const [raw, text] of cases) assert.equal(readable(raw, names).text, text, raw);
  assert.deepEqual(idsIn('<@U0DANA> <@U0DANA|dana> <@W0KIM>'), ['U0DANA', 'W0KIM']);
  assert.deepEqual(['<!channel>', '<!subteam^S0OPS>', '@here', 'here'].map(callsMany), [
    true,
    true,
    false,
    false,
  ]);
});

test('slack.broadcast: what calls everybody is found, and nothing that looks a little like it', () => {
  assert.deepEqual(broadcastsIn('@here and @Channel, and @everyone.'), ['@here', '@channel', '@everyone']);
  for (const text of ['sam@here.example', '@hereby', '@channel-7', 'a/@here', 'here'])
    assert.deepEqual(broadcastsIn(text), [], text);
});

test('slack.text: a text of ours is words alone, but for a name with its own id and for a call that it spells out', () => {
  const nameOf = (id: string) => ({ U0DANA: 'Dana Reed' })[id];
  const cases: [text: string, sent: string][] = [
    ['Hello @Dana Reed (U0DANA)!', 'Hello <@U0DANA>!'],
    // Another name before the id of somebody, and somebody who is not there.
    ['Hello @Kim Lee (U0DANA)', 'Hello @Kim Lee (U0DANA)'],
    ['Hello @Kim Lee (U0KIM)', 'Hello @Kim Lee (U0KIM)'],
    [
      '<!channel> <@U0DANA> <https://x.example|y>',
      '&lt;!channel&gt; &lt;@U0DANA&gt; &lt;https://x.example|y&gt;',
    ],
    ['@here lunch & more', '<!here> lunch &amp; more'],
  ];
  for (const [text, sent] of cases) assert.equal(outgoing(text, nameOf), sent, text);
  assert.deepEqual(mentionedIn('@Dana Reed (U0DANA), @Dana Reed (U0DANA)'), [
    { id: 'U0DANA', name: 'Dana Reed' },
  ]);
});

test('slack.text: ids of messages stand in the order of their times', () => {
  assert.ok(compareTs('999999999.000100', '1000000000.000001') < 0);
  assert.ok(compareTs('1000000000.000002', '1000000000.000001') > 0);
  assert.equal(tsAt(1_800_000_000_123), '1800000000.123000');
  assert.deepEqual(['1800000000.123000', '1800000000', "1' OR 1", ''].map(isTs), [true, false, false, false]);
});

test('slack.audience: the same people give the same digest, and each difference is said by name', () => {
  const before: Audience = {
    ...{ name: 'team', members: ['U0DANA', 'U0KIM'], guests: [], outsiders: [], organisations: [] },
    isArchived: false,
  };
  const now: Audience = {
    ...{ ...before, members: ['U0DANA', 'U0LEE', 'U0PAT'], guests: ['U0PAT'], outsiders: ['U0LEE'] },
    organisations: ['T0BIRCH'],
  };
  assert.equal(digestOf(before), digestOf({ ...before }));
  assert.notEqual(digestOf(before), digestOf(now));
  assert.notEqual(digestOf(before), digestOf({ ...before, name: 'crew' }));
  const change = changesIn(before, now, (id) => id);
  assert.deepEqual([change.strangers, change.left], [['U0LEE', 'U0PAT'], ['U0KIM']]);
  assert.deepEqual(change.lines, [
    'U0LEE, U0PAT joined, as a guest or from another company.',
    'U0KIM left.',
    'Another company can read it now.',
  ]);
});
