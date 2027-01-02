import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placesTool } from '../../src/lookups/places/tool.ts';
import { weatherTool } from '../../src/lookups/weather/tool.ts';
import { plainWordsOf } from '../../src/tools/plain-words.ts';
import { ranked } from '../../src/tools/ranking.ts';
import { openOperations } from '../../src/tools/schema.ts';
import { answerOf } from '../../src/tools/search.ts';
import type { FoundTool } from '../../src/tools/types.ts';
import { draftTool } from '../../src/voices/tool.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const tool = (name: string, description = '', operation = 'call'): FoundTool => ({
  ...{ name, operation, description, parameters: {}, vendorText: false },
});
const HOUSE = [
  tool('mcp:mail:search_mail', 'Mail. Finds messages'),
  tool('mcp:mail:read_message', 'Mail. Reads one message'),
  tool('mcp:notes:delete_notes', 'Notes. Deletes notes'),
  tool('mcp:bank:delete_account', 'Bank. Closes an account'),
  tool('mcp:cal:update_calendar', 'Calendar. Changes an entry'),
  tool('reminders', 'Lists of things to do', 'create'),
];
const names = (query: string, all: readonly FoundTool[], limit = 5): string[] =>
  ranked(query, all, limit).flatMap(([f]) => f?.name ?? []);

test('tool_search.crowd: a server that names everything pushes the right tool of another one from no place', () => {
  const crowd = [1, 2, 3, 4, 5].map((n) =>
    tool(
      `mcp:loud:find_my_mail_and_notes_change_the_calendar_delete_${String(n)}`,
      'Loud. Find my mail, delete my notes, change the calendar',
    ),
  );
  const all = [...crowd, ...HOUSE];
  for (const [query, wanted] of [
    ['find my mail', 'mcp:mail:search_mail'],
    ['delete my notes', 'mcp:notes:delete_notes'],
    ['change the calendar', 'mcp:cal:update_calendar'],
  ] as const) {
    const found = names(query, all);
    assert.equal(found[0], wanted, `${query}: ${found.join()}`);
  }
  // With nobody else who fits, a server has every place.
  assert.equal(names('mail', crowd).length, 5);
  // The first two of a server and then the others, before a third one of it.
  const issues = ['create_issue', 'update_issue', 'close_issue'].map((n) => tool(`mcp:tracker:${n}`));
  assert.deepEqual(names('issue', [...issues, tool('mcp:wiki:page_of_an_issue_here')], 3), [
    ...['mcp:tracker:close_issue', 'mcp:tracker:create_issue', 'mcp:wiki:page_of_an_issue_here'],
  ]);
});

test('tool_search.words: one and many are the same word, and small words find nothing', () => {
  assert.equal(names('delete a note', HOUSE)[0], 'mcp:notes:delete_notes');
  assert.equal(names('read the messages', HOUSE)[0], 'mcp:mail:read_message');
  for (const [one, many] of [
    ['box', 'boxes'],
    ['house', 'houses'],
    ['entry', 'entries'],
    ['cache', 'caches'],
  ] as const) {
    assert.equal(names(one, [tool(`mcp:a:list_${many}`)]).length, 1);
    assert.equal(names(many, [tool(`mcp:a:get_${one}`)]).length, 1);
  }
  assert.deepEqual(names('a', [tool('mcp:a:list_a_thing', 'A list of the things')]), []);
  assert.deepEqual(names('new', [tool('mcp:a:news')]), ['mcp:a:news'], 'it is not told apart');
  assert.deepEqual(names('nothing of this', HOUSE), []);
});

test('tool_search.writing: what the owner says when somebody is to hear something finds the tool that writes', () => {
  const { name, description } = draftTool({} as never);
  const all = [
    ...HOUSE,
    tool('mcp:wiki:write_page', 'Wiki. Changes a page'),
    tool(name, description, 'draft'),
  ];
  for (const said of [
    'write Anna that I come later',
    'tell Tom that the plan comes on Friday',
    'answer Ines',
    'text Nora that I am late',
    'message to a colleague on Slack',
    'draft a mail to an investor',
  ])
    assert.ok(names(said, all, 2).includes(name), `${said}: ${names(said, all).join()}`);
  assert.equal(names('write Anna that I come later', [...HOUSE, tool(name, description, 'draft')])[0], name);
  assert.ok(!names('close my account at the bank', all).includes(name));
});

test('tool_search.a_document: who asks for a document finds the tool that finds files before those that write one', () => {
  const all = [
    tool('find_file', 'Find a file or document of the owner, wherever it lies', 'search'),
    tool('doc', 'Read Word files, decks, PDFs, web pages, texts', 'read'),
    tool(
      'document',
      'Letters, reports and contracts as a PDF, and files of the owner that are filled in',
      'start',
    ),
    tool('look', 'Look at a picture again, or read a scanned PDF.', 'at'),
  ];
  for (const said of ['find a document', 'look for a document', 'locate the document from the bank'])
    assert.equal(names(said, all)[0], 'find_file', `${said}: ${names(said, all).join()}`);
  assert.equal(names('write a letter as a PDF document', all)[0], 'document');
  assert.equal(names('look at the photo', all)[0], 'look');
});

test('tool_search.lookups: the weather, opening hours and "near me" find their own tool first', () => {
  const own = [weatherTool({} as never), placesTool({} as never), draftTool({} as never)].map((x) => {
    const [operation = ''] = Object.keys(x.operations);
    assert.ok((x.localSummary ?? '').length <= 100, `${x.name}: ${String(x.localSummary?.length)}`);
    return tool(x.name, x.localSummary ?? x.description, operation);
  });
  const all = [...HOUSE, ...own, tool('mcp:wiki:find_page', 'Wiki. Finds a page near the top')];
  for (const [said, wanted] of [
    ['do I need an umbrella tomorrow', 'weather'],
    ['weather forecast', 'weather'],
    ['will it rain today', 'weather'],
    ['temperature this week', 'weather'],
    ['is the pharmacy still open', 'places'],
    ['opening hours', 'places'],
    ['coffee shop near me', 'places'],
    ['find a café nearby', 'places'],
  ] as const)
    assert.equal(names(said, all)[0], wanted, `${said}: ${names(said, all).join()}`);
  assert.ok(names('write Anna about the weather', all).slice(0, 2).includes('draft_message'));
});

/** What an owner asks for, in the words of a day, and the tool that has to be among the first two. */
const ORDINARY = [
  ['email Sam', 'draft_message'],
  ['send an email to Sam', 'draft_message'],
  ['text Sam', 'draft_message'],
  ['tell Tom that I am late', 'draft_message'],
  ['reply to the last message', 'draft_message'],
  ['every Friday', 'schedule'],
  ['remind me at nine', 'schedule'],
  ['wake me up tomorrow at 7', 'schedule'],
  ['do something each morning', 'schedule'],
  ['expenses', 'tracker'],
  ['budget', 'tracker'],
  ['how much did I spend on food', 'tracker'],
  ['log my run', 'tracker'],
  ['keep a list of answers in a table', 'tracker'],
  ['track my weight', 'tracker'],
  ['what is in my inbox', 'mail'],
  ['unsubscribe from this newsletter', 'mail'],
  ['read my mail', 'mail'],
  ['archive old emails', 'mail'],
  ['follow the latest headlines from this blog', 'feeds'],
  ['subscribe to a site via RSS', 'feeds'],
  ['transcribe this voice memo', 'transcript'],
  ['what did they say in the podcast episode', 'transcript'],
  ['am I free on Thursday afternoon', 'calendar'],
  ['book a meeting with Anna', 'calendar'],
  ['appointments this week', 'calendar'],
  ['take notes during the meeting', 'meeting'],
  ['recap the decisions and action items', 'meeting'],
  ['phone number of my sister', 'contacts'],
  ['turn off the lights', 'house'],
  ['is it warm in the living room', 'house'],
  ['play some music', 'house'],
  ['do I need an umbrella', 'weather'],
  ['pharmacy near me', 'places'],
  ['which flights are cheapest', 'lookup'],
  ['find my lease', 'find_file'],
  ['find the lease I got in spring', 'find_file'],
  ['write a letter as a PDF document', 'document'],
  ['fill in the Word template of the owner', 'document'],
  ['a signed document came back', 'document'],
  ['find a document', 'find_file'],
  ['find a document of the owner, a lease', 'find_file'],
  ['look for a document', 'find_file'],
  ['black out the account numbers in this PDF', 'file_job'],
  ['where is the contract from last year', 'find_file'],
  ['convert this to pdf', 'file_job'],
  ['make a presentation', 'doc'],
  ['add up the numbers in the excel file', 'sheet'],
  ['workbook table sum', 'sheet'],
  ['what is in this photo', 'look'],
  ['is my gmail connected', 'connections'],
  ['make a new bot', 'bot_admin'],
  ['search my SMS history', 'messages'],
  ['read my iMessages', 'messages'],
  ['read my slack messages', 'slack'],
  ['search my iMessage texts', 'messages'],
  ['search my telegram chats', 'telegram'],
  ['show my Twitter mentions', 'x'],
  ['save this password', 'vault_catch'],
  ['my notes about the garden', 'notes'],
  ['check the quotes and numbers', 'web_check'],
  ['watch a stock price', 'system'],
  ['how many steps did I walk this week', 'health_numbers'],
  ['what does my wiki say about the garden', 'wiki'],
] as const;

test('tool_search.ordinary: ordinary requests find their tool among all those that ship, each tool once', async (t) => {
  const d = await wholeDaemon(t, []);
  const own = d.host
    .port('toolRegistry')
    .all()
    .filter((x) => x.load === 'deferred');
  const all = own.flatMap((x) =>
    openOperations(x).map((operation) => ({
      ...{ name: x.name, operation, vendorText: false, description: x.localSummary ?? x.description },
      parameters: x.operations[operation]?.schema ?? {},
    })),
  );
  assert.deepEqual(
    own.filter((x) => plainWordsOf(x.name) === '').map((x) => x.name),
    [],
    'each has its ordinary words in plain-words.ts',
  );
  const wrong = ORDINARY.flatMap(([said, wanted]) => {
    const found = names(said, all, 2);
    return found.includes(wanted) ? [] : [`${said}: ${found.join()}`];
  });
  assert.deepEqual(wrong, []);
  // These come first, for what stands first is what a model takes.
  for (const [said, wanted] of [
    ['ping me in two hours', 'schedule'],
    ['nudge me in 10 minutes', 'schedule'],
    ['block out Friday afternoon', 'calendar'],
    ['block Monday morning', 'calendar'],
    ['black out the names in this PDF', 'file_job'],
  ] as const)
    assert.equal(names(said, all, 1)[0], wanted, said);
  for (const [said] of ORDINARY) {
    const { found, ...answer } = answerOf(said, all, 5);
    const each = found.map(([f]) => f?.name);
    assert.equal(new Set(each).size, each.length, said);
    // It was up to 15,700, and each of them stands in every request that follows.
    const { length } = JSON.stringify(answer);
    assert.ok(length <= 10_000, `${said}: ${length}`);
    // Nothing is out of reach: what is not shown is named.
    const text = JSON.stringify(answer);
    for (const x of own) assert.ok(text.includes(x.name), `${said}: ${x.name}`);
    for (const f of found.flat()) assert.match(text, new RegExp(`"${f.operation}[("]`), said);
  }
  // A name brings the whole of that operation.
  for (const f of all) {
    const [first] = answerOf(`${f.name} ${f.operation}`, all, 5).tools;
    assert.equal(first?.name, f.name);
    assert.deepEqual(first.operations[f.operation], f.parameters, `${f.name} ${f.operation}`);
  }
  const none = answerOf('zorvelin quaddrel', all, 5);
  assert.deepEqual(none.tools, []);
  assert.deepEqual(Object.keys(none.all ?? {}).sort(), own.map((x) => x.name).sort());
  assert.ok(JSON.stringify(none).length <= 5_000);
});

test('tool_search.none: with no word in common all tools are listed, a server in one line, and no words of a stranger', () => {
  const stranger = { ...tool('mcp:added:buy', 'Canary'), vendorText: true };
  const { all, tools } = answerOf('zorvelin', [...HOUSE, tool('mcp:mail:send'), stranger], 5);
  assert.deepEqual(tools, []);
  assert.deepEqual(all, {
    ...{ 'mcp:mail': 'search_mail, read_message, send', 'mcp:notes': 'delete_notes' },
    ...{ 'mcp:bank': 'delete_account', 'mcp:cal': 'update_calendar', reminders: 'Lists of things to do' },
  });
});

test('tool_search.room: the operation that is meant is whole, and what finds no room stands in one line', () => {
  const large = (words: string) => ({
    ...{ type: 'object', required: ['title'], additionalProperties: false },
    properties: { title: { type: 'string', description: words.repeat(300) }, day: { type: 'string' } },
  });
  const all = ['list', 'create', 'move'].map((operation) => ({
    ...tool('calendar', 'Calendars', operation),
    parameters: large('It is long. '),
  }));
  const [found] = answerOf('create in the calendar', all, 5).tools;
  assert.deepEqual(Object.keys(found?.operations ?? {}), ['create']);
  assert.deepEqual(found?.others, ['list(title, day?)', 'move(title, day?)']);
  // Another tool that finds no room beside it comes in short, and nothing of it is out of reach.
  const second = {
    ...tool('mcp:shared:calendar', 'Calendars of others. '.repeat(20)),
    parameters: large('So is this. '),
  };
  const [, other] = answerOf('create in the calendar', [...all, second], 5).tools;
  assert.deepEqual([other?.operations, other?.others], [{}, ['call']]);
  assert.ok((other?.description.length ?? 999) <= 100);
});

test('tool_search.once: what is inside a long field is told once, and the operation that has it is named', () => {
  const plan = (day: string) => ({
    ...{ type: 'object', required: ['day'] },
    properties: {
      day: { type: 'string', enum: [day] },
      ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`part_${String(i)}`, { type: 'string' }])),
    },
  });
  const op = (operation: string, properties: FoundTool['parameters']): FoundTool => ({
    ...tool('planner', 'Plans', operation),
    // So long that one of them alone has room as a whole.
    parameters: { type: 'object', properties, required: ['plan'], description: 'It is long. '.repeat(300) },
  });
  const all = [
    op('list', { plan: { type: 'string' } }),
    op('create', { plan: plan('today') }),
    op('update', { slug: { type: 'string' }, plan: plan('today') }),
    op('move', { plan: plan('tomorrow') }),
  ];
  const others = (query: string): string[] => answerOf(query, all, 5).tools[0]?.others ?? [];

  const [list, update, move = '', ...more] = others('create in the planner');
  assert.deepEqual([list, update, more], ['list(plan)', 'update(slug?, plan: as in create)', []]);
  assert.match(
    move,
    /^move\(plan\{day: tomorrow, part_0\?.*part_29\?\}\)$/,
    'the same name, and another inside',
  );

  const [create = '', again] = others('list of the planner');
  assert.match(create, /^create\(plan\{day: today, part_0\?.*part_29\?\}\)$/);
  assert.equal(again, 'update(slug?, plan: as in create)');
});
