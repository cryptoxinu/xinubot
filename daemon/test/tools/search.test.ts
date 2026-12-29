import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placesTool } from '../../src/lookups/places/tool.ts';
import { weatherTool } from '../../src/lookups/weather/tool.ts';
import { ranked, told } from '../../src/tools/search.ts';
import type { FoundTool } from '../../src/tools/types.ts';
import { draftTool } from '../../src/voices/tool.ts';
import { documentTool } from '../../src/compose/tool.ts';
import { fileJobTool } from '../../src/file-jobs/tool.ts';
import { findFileTool } from '../../src/tools/find-file/index.ts';
import { openOperations } from '../../src/tools/schema.ts';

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
  ranked(query, all, limit).map((f) => f.name);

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

test('tool_search.alike: a tool with many operations leaves room for others that fit as well', () => {
  const { name, description } = draftTool({} as never);
  const all = [
    ...['read', 'find', 'edit', 'create', 'pdf', 'undo'].map((op) => tool('doc', 'Writes files', op)),
    ...['start', 'write', 'render', 'deliver'].map((op) => tool('document', 'You write letters', op)),
    tool(name, description, 'draft'),
  ];
  const found = ranked('write Anna that I come later', all, 5);
  assert.ok(
    found.some((f) => f.name === name),
    found.map((f) => `${f.name}.${f.operation}`).join(),
  );
  // Those of one tool still stand in its own order, and take every place that nobody else wants.
  const [, ...docs] = all;
  assert.deepEqual(
    ranked('writes files', docs.slice(0, 5), 5).map((f) => f.operation),
    ['find', 'edit', 'create', 'pdf', 'undo'],
  );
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

test('tool_search.documents: a document to be found, one to be written and one to be blacked out each find their own tool', () => {
  const all = [documentTool, findFileTool, fileJobTool].flatMap((make) => {
    const x = make({} as never);
    return openOperations(x).map((operation) => tool(x.name, x.localSummary ?? x.description, operation));
  });
  for (const [said, wanted] of [
    ['find a document of the owner, a lease', 'find_file'],
    ['find the lease I got in spring', 'find_file'],
    ['look for a document', 'find_file'],
    ['black out the account numbers in this PDF', 'file_job'],
    ['write a letter as a PDF document', 'document'],
    ['fill in the Word template of the owner', 'document'],
    ['a signed document came back', 'document'],
  ] as const)
    assert.equal(names(said, all)[0], wanted, `${said}: ${names(said, all).join()}`);
});

test('tool_search.once: what a tool says of itself stands with the first of its operations alone', () => {
  const [a, b] = [tool('notes', 'Keeps notes', 'add'), tool('notes', 'Keeps notes', 'read')];
  const other = tool('mail', 'Keeps notes', 'read');
  assert.deepEqual(
    told([a, b, other]).map((f) => f['description']),
    ['Keeps notes', undefined, 'Keeps notes'],
  );
});

test('tool_search.room: the best tool comes whole, and a large one behind it with the words that bring it', () => {
  const large = (name: string, operation: string): FoundTool => ({
    ...tool(name, 'Keeps notes', operation),
    parameters: { type: 'object', description: 'x'.repeat(6000) },
  });
  const found = told([
    large('best', 'one'),
    large('best', 'two'),
    large('other', 'add'),
    large('mcp:notes:add', 'call'),
  ]);
  assert.deepEqual(
    found.map((f) => 'parameters' in f),
    [true, true, false, true],
  );
  const { more = '' } = (found[2] ?? {}) as { more?: string };
  const asked = /"(.*)"/.exec(more)?.[1] ?? assert.fail(more);
  const all = [tool('best', '', 'one'), tool('other', '', 'read'), tool('other', '', 'add')];
  assert.deepEqual(
    ranked(asked, all, 1).map((f) => [f.name, f.operation]),
    [['other', 'add']],
  );
});
