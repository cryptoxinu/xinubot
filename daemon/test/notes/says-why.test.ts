import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { helperMethods } from '@xinu/proto/validators';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const notes = (operation: string, args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'notes', operation, args });

test('notes.says_why: each operation answers with the one reason, and nothing is asked, done or said to be saved', async (t) => {
  const d = await wholeDaemon(t, [
    call('tool_search', { op: 'search', query: 'read my notes in the Notes app' }),
    notes('list', { text: 'packing list' }),
    notes('create', { title: 'Packing list', text: 'A tent.' }),
    notes('append', { id: 'one', text: 'A stove.' }),
    { events: [{ text: 'Notes lets no program in. Here is the text to save there.' }, { stop: 'end' }] },
  ]);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Put a packing list into Notes'), 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  const [, found = '', ...answers] = d.script.seen.map(textOf);
  assert.match(found, /Apple's Notes app: why notes there cannot be read or written/);
  assert.equal(answers.length, 3);
  for (const said of answers) {
    assert.match(said, /unsupported \(no_route\): Apple keeps your notes in iCloud/);
    assert.match(said, /I can keep the note myself, or hand you the text to save in Notes\./);
  }
  assert.deepEqual(
    d.rows("SELECT tool, status FROM steps WHERE kind = 'tool' ORDER BY n").map((s) => Object.values(s)),
    [['tool_search', 'done'], ...['notes', 'notes', 'notes'].map((tool) => [tool, 'failed'])],
  );
  assert.deepEqual(d.rows('SELECT id FROM actions'), [], 'no yes is asked for what cannot be done');
});

test('notes.no_method: Xinu Host has no way to Notes or Reminders, not even by name', () => {
  const names = Object.keys(helperMethods);
  assert.ok(names.includes('apple.messages.search'));
  assert.deepEqual(
    names.filter((name) => /^apple\.(?:notes|reminders)\./.test(name)),
    [],
  );
});
