import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Turn } from '../support/scripted-provider/script.ts';
import { newsOf } from '../../src/skills/hints.ts';
import { indexText, readIndex } from '../../src/skills/index-text.ts';
import { skillText } from '../support/skills-start.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const entry = (name: string, line = `Does ${name}.`) => ({ name, line, uses: 0, builtin: false });
const on = (name: string, line = `Does ${name}.`) => ({ name, line, origin: 'shared' as const });
const none = new Set<string>();

test('news: an index is read back, whatever stands around it and whatever it left out', () => {
  const few = readIndex(
    `# Skills\n\n${indexText([entry('a'), entry('b-c', 'One: two.')])}\n\n# Connections\n\nmail: x`,
  );
  assert.deepEqual(
    [[...few.lines], few.more],
    [
      [
        ['a', 'Does a.'],
        ['b-c', 'One: two.'],
      ],
      false,
    ],
  );
  const many = readIndex(indexText(Array.from({ length: 400 }, (_, i) => entry(`skill-number-${i}`))));
  assert.ok(many.more && many.names.size > 10);
  const old =
    'Ways to do things, written for you. Before work that one fits, load it and follow it: ' +
    'tool_call with name "skill", operation "load", args {"name": "…"}.\na: Does a.';
  assert.deepEqual([...readIndex(old).lines], [['a', 'Does a.']], 'of a conversation from before');
  assert.deepEqual(readIndex('no index').names, none);
});

test('news: only what is listed can be gone, and only what the index does not say is new', () => {
  const frozen = readIndex(indexText([entry('a'), entry('b')]));
  assert.deepEqual(newsOf(frozen, [on('a'), on('b')], none), { changed: [], gone: [] });
  assert.deepEqual(newsOf(frozen, [on('a', 'New.'), on('c')], none), {
    changed: [
      { name: 'a', line: 'New.' },
      { name: 'c', line: 'Does c.' },
    ],
    gone: ['b'],
  });
  const long =
    'Looks through the offers of the week and says which of them are worth a visit, and what they cost.';
  const cutLines = Array.from({ length: 60 }, (_, i) => entry(`skill-${i}`, long));
  assert.deepEqual(
    newsOf(
      readIndex(indexText(cutLines)),
      cutLines.map((e) => on(e.name, long)),
      none,
    ),
    { changed: [], gone: [] },
    'a line that was cut to fit is no change',
  );
  // Of what the index left out nobody knows that it is new, unless its file was written since.
  const cut = { ...frozen, more: true };
  assert.deepEqual(newsOf(cut, [on('a'), on('b'), on('c')], none).changed, []);
  assert.deepEqual(newsOf(cut, [on('a'), on('b'), on('c')], new Set(['shared c'])).changed.length, 1);
});

test('daemon.skill_news: said as long as the index is wrong; no word of another space, of one that is off or of a site', async (t) => {
  const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
  const d = await wholeDaemon(
    t,
    Array.from({ length: 4 }, () => says('Yes.')),
  );
  const write = (path: string, text: string) =>
    d.phone.change('POST', '/bots/primary/files', { path: `skills/${path}`, text, baseCommit: '' });
  const newest = (): string => {
    const { messages } = JSON.parse(d.server.calls().at(-1)?.body ?? '{}') as JsonObject;
    return JSON.stringify((messages as unknown[]).at(-1));
  };
  await write('old-one/SKILL.md', skillText('old-one'));
  const thread = await d.thread();
  await d.ask(thread, 'hello');
  assert.doesNotMatch(newest(), /New or changed|No longer/);
  await write('old-one/sites/shop.json', '{}');
  await write('elsewhere/SKILL.md', skillText('elsewhere', 'x', '', 'metadata:\n  xinu-spaces: work\n'));
  await write('asleep/SKILL.md', skillText('asleep', 'x', '', 'metadata:\n  xinu-enabled: "false"\n'));
  await d.ask(thread, 'hello again');
  assert.doesNotMatch(newest(), /New or changed|No longer|elsewhere|asleep/);
  await write('fresh/SKILL.md', skillText('fresh'));
  for (const text of ['one', 'two']) {
    await d.ask(thread, text);
    assert.match(newest(), /New or changed: fresh: Does fresh\./, text);
  }
});
