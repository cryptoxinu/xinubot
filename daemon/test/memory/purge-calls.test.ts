import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { fakeTool } from '../support/tool-start.ts';
import { says } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const looks = (text: string): Turn => ({
  events: [{ tool_call: { name: 'atlas', args: { op: 'find', text } } }, { stop: 'tool_calls' }],
});

test('purge.calls: what a bot asked of a tool after it had read a message goes with it, and what it asked before stays', async (t) => {
  const atlas = fakeTool('atlas', { find: {} });
  const d = await wholeDaemon(
    t,
    [looks('ferry timetable'), says('At noon.'), looks('hotel near the quokkas'), says('There is one.')],
    { tools: [atlas] },
  );
  const thread = await d.thread();
  await d.ask(thread, 'When does it leave?');
  await d.ask(thread, 'I am off to see small marsupials.');
  assert.equal(atlas.ran.length, 2);
  const inFiles = (words: string): boolean => {
    const folder = join(d.root, 'blobs');
    return readdirSync(folder).some((f) => readFileSync(join(folder, f), 'latin1').includes(words));
  };
  assert.deepEqual([inFiles('ferry timetable'), inFiles('quokkas')], [true, true]);

  const [message] = d.rows(
    "SELECT id FROM messages WHERE role = 'owner' ORDER BY created_at DESC, rowid DESC LIMIT 1",
  );
  const refs = [message?.['id'] as string];
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length === 1);
  assert.deepEqual([inFiles('ferry timetable'), inFiles('quokkas')], [true, false]);
});
