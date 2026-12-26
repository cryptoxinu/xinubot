import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { factsOf, fakeTool, words } from '../support/tool-start.ts';
import { says } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const HOUR = 60 * 60_000;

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

test('purge.calls: it goes with the message as well when the clock was put back before the call', async (t) => {
  const atlas = fakeTool('atlas', { find: {} });
  const turns = [
    ...[looks('ferry timetable'), says('At noon.')],
    ...[looks('hotel near the quokkas'), says('There is one.')],
  ];
  let asked = 0;
  const d: WholeDaemon = await wholeDaemon(
    t,
    () => {
      // The model has read the message by now, and what it asks for is written down an hour earlier.
      if (asked === 2) d.setClock(-HOUR);
      return turns[asked++];
    },
    { tools: [atlas] },
  );
  // No request may be older than the daemon.
  d.setClock(3 * HOUR);
  const thread = await d.thread();
  await d.ask(thread, 'When does it leave?');
  await d.ask(thread, 'I am off to see small marsupials.');
  const inFiles = (words: string): boolean => {
    const folder = join(d.root, 'blobs');
    return readdirSync(folder).some((f) => readFileSync(join(folder, f), 'latin1').includes(words));
  };
  assert.deepEqual([inFiles('ferry timetable'), inFiles('quokkas')], [true, true]);
  const [message] = d.rows("SELECT id FROM messages WHERE role = 'owner' ORDER BY n DESC LIMIT 1");
  const refs = [message?.['id'] as string];
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length === 1);
  assert.deepEqual([inFiles('ferry timetable'), inFiles('quokkas')], [true, false]);
});

test('purge.calls: a call as it stood while the owner was asked goes too, though nothing names it any more (OA-7)', async (t) => {
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect', does: () => Promise.resolve(words('It is sent.')) } },
    {
      facts: () => {
        const target = { app: 'com.example.chat', recipients: ['sam'] };
        return Promise.resolve(
          factsOf({ risks: ['desktop_commit'], target, payload: Buffer.from('a payload') }),
        );
      },
    },
  );
  const args = { op: 'send', text: 'off to the quokkas' };
  const d = await wholeDaemon(
    t,
    [{ events: [{ tool_call: { name: 'post', args } }, { stop: 'tool_calls' }] }, says('Done.')],
    { tools: [post] },
  );
  await d.ask(await d.thread(), 'Tell them that I am off to see small marsupials.');
  await d.settled(await d.approve());
  assert.equal(post.ran.length, 1);
  const holding = (): string[] => {
    const folder = join(d.root, 'blobs');
    return readdirSync(folder).filter((f) => readFileSync(join(folder, f), 'latin1').includes('quokkas'));
  };
  // The purge knows it by when it was written, which was while the step was under way and not as that ended.
  const [draft] = d.rows(
    `SELECT b.sha256 AS sha FROM blobs b, steps s WHERE s.kind = 'tool' AND b.refs = 0
       AND b.created_at >= s.started_at AND b.created_at < s.ended_at`,
  );
  assert.ok(holding().includes(String(draft?.['sha'])), 'the call as it waited is still there');
  const refs = d.rows("SELECT id FROM messages WHERE role = 'owner' UNION SELECT id FROM actions");
  const all = refs.map((r) => r['id'] as string);
  const authority = d.phone.own({ kind: 'purge', refs: all }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs: all, authority });
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length === 1);
  assert.deepEqual(holding(), []);
});
