import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelName } from '../../src/models/names.ts';
import { itemWords } from '../../src/policy/item-words.ts';

test('policy.words: a model is called as its maker calls it', () => {
  const names = ['claude-opus-5-6', 'claude-haiku-5-5-20261001', 'models/gemini-4-pro', 'main'];
  assert.deepEqual(names.map(modelName), [
    ...['Claude Opus 5.6', 'Claude Haiku 5.5 20261001', 'Gemini 4 Pro', 'Main'],
  ]);
});

test('policy.words: every kind of rule has a sentence, and an odd one still says what it is', () => {
  const cases: [string, string, Parameters<typeof itemWords>[2], string][] = [
    ['limit', 'month', { ceilingMicro: 100_000_000 }, 'In a month, all together: at most $100.00'],
    [
      'limit',
      'automation:primary/morning-news',
      { ceilingMicro: 500_000 },
      'In a day, morning news: at most $0.50',
    ],
    ['limit', 'day', 'odd', 'In a day, all together: at most an amount that cannot be read'],
    [
      'thing_setting',
      '*/work/mail.send',
      'always_ask',
      'Every bot needs your OK each time to use mail, send in Work',
    ],
    ['thing_setting', 'ada/*/shell.*', 'block', 'Ada may never run commands on your Mac'],
    ['thing_setting', '*/work/shell.run', 'block', 'No bot may run commands on your Mac in Work'],
    ['thing_setting', '*/*/mail.send', 'block', 'No bot may use mail, send'],
    ['thing_setting', 'ada/work/sheet', 'block', 'Ada may never read and change tables in Work'],
    ['thing_setting', 'ada/*/doc.pdf', 'always_ask', 'Ada needs your OK each time to make PDFs'],
    [
      ...(['thing_setting', 'poppy/personal/calendar.create', 'allow'] as const),
      'Poppy may create events in your personal calendar without asking',
    ],
    [
      ...(['thing_setting', 'ada/work/web_search', 'always_ask'] as const),
      'Ada needs your OK each time to search the web in Work',
    ],
    ['thing_setting', 'ada/work/mail.send', 7, 'Ada in work, mail.send: 7'],
    ['thing_setting', 'mac_approval_on_host', 'allow', 'This Mac may approve too'],
    [
      ...(['thing_setting', 'second_look', true] as const),
      'A second model looks at what goes to others before it goes',
    ],
    ['thing_setting', 'mcp:tasks', { enabled: true }, 'Your bots may use the connector tasks'],
    ['thing_setting', 'mcp:tasks', null, 'Your bots may no longer use the connector tasks'],
    [
      'thing_setting',
      'mcp:tasks:add_task',
      { toolDigest: 'x' },
      'Your bots may use add_task of tasks, as your rules say',
    ],
    [
      ...(['thing_setting', 'mcp:tasks:add_task', { setting: 'always_ask' }] as const),
      'Your bots need your OK each time to use add_task of tasks',
    ],
    ['thing_setting', 'mcp:tasks:add_task', { setting: 'block' }, 'No bot may use add_task of tasks'],
    ['thing_setting', 'connection.acc_1.paused', false, 'A connection goes on'],
    [
      ...(['thing_setting', 'slack:acc_01JZ0000000000000000000000:starts_work', true] as const),
      'New messages in one of your Slack accounts may start work',
    ],
    [
      ...(['thing_setting', 'slack:acc_01JZ0000000000000000000000:conversation:C0TEAM', 'none'] as const),
      'A Slack conversation is closed to your bots',
    ],
    [
      ...(['thing_setting', 'slack:acc_01JZ0000000000000000000000:conversation:C0TEAM', 'write'] as const),
      'Your bots may write in a Slack conversation',
    ],
    [
      ...(['thing_setting', 'slack:acc_01JZ0000000000000000000000:conversation:C0TEAM', null] as const),
      'Your bots only read in a Slack conversation',
    ],
    ['thing_setting', 'full_access', { choice: 'on', manifest: 'a'.repeat(64) }, 'Every bot has full access'],
    ['thing_setting', 'full_access', 'ask_first', 'Every bot asks you first'],
    ['thing_setting', 'full_access', null, 'Nothing is chosen for every bot'],
    ['thing_setting', 'ada.full_access', { choice: 'on', manifest: 'odd' }, 'Ada asks you first'],
    ['thing_setting', 'ada.full_access', null, 'Ada does as every bot does'],
    [
      ...(['thing_setting', 'send.known', 'send'] as const),
      'Messages to people you have written to go out without being shown to you',
    ],
    ['thing_setting', 'send.new', 'show', 'Messages to new people are shown to you first'],
    ['thing_setting', 'undo_seconds', 20, 'What is sent waits 20 seconds, so that you can undo it'],
    ['thing_setting', 'local_only.work', true, 'Nothing from Work goes to a search outside this Mac'],
    [
      'thing_setting',
      'mcp:tasks:list',
      { setting: 'allow' },
      'Your bots may use list of tasks without asking',
    ],
    ['bot_permission', 'ada.mode', 'read_only', 'Ada only looks things up'],
    ['bot_permission', 'ada.spaces', ['work', 'personal'], 'Ada works in work, personal'],
    ['bot_permission', 'ada.tools.allow', [], 'Ada may use no tool'],
    [
      ...['provider_entry', 'work/openai'],
      { trains: 'unknown', models: [{ model: 'gpt-6.3-astra' }] },
      'OpenAI may answer in Work, with GPT 6.3 Astra. Nothing private goes to OpenAI.',
    ] as unknown as [string, string, null, string],
    [
      ...['provider_entry', 'personal/anthropic'],
      { trains: 'no', models: ['opus-5-6', 'opus-5-6', 'haiku-5-5'].map((m) => ({ model: `claude-${m}` })) },
      'Anthropic may answer in Personal, with Claude Opus 5.6 and Claude Haiku 5.5. You confirm that Anthropic does not train on what you send.',
    ] as unknown as [string, string, null, string],
    ['text_rule', 'r1', 'Ask before a mail to a client', 'Ask before a mail to a client'],
    ['of_a_later_lane', 'some_key', { a: 1 }, 'Some key'],
  ];
  for (const [kind, key, value, words] of cases) assert.equal(itemWords(kind, key, value), words);
});

test('policy.words: what another Mac of the owner may do has a sentence for each part', () => {
  const of = (part: string, value: Parameters<typeof itemWords>[2]): string =>
    itemWords('thing_setting', `node:dev_01JZ0000000000000000000LAP:ns:${part}`, value, 'The laptop');
  assert.deepEqual(
    [of('desk', { v: 1 }), of('desk', null), of('shell', { v: 1 }), of('shell', null)],
    [
      'Your bots may see and use The laptop for work that you order',
      'Your bots may no longer see or use The laptop',
      'Your bots may run commands on The laptop, in a folder that you name',
      'Your bots may no longer run commands on The laptop',
    ],
  );
  const house = { v: 1, name: 'Lake "house"', mark: 'm'.repeat(43) };
  assert.equal(of('house', house), `The laptop may use the things of the house "Lake 'house'"`);
  assert.equal(of('house', null), 'The laptop no longer helps with the things of a house');
});
