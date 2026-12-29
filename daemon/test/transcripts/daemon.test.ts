import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject, MessageBlock } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { says, textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { typed } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { Ears } from './ears.ts';

const calls = (name: string, operation: string, args: JsonObject = {}): Turn => ({
  events: [
    { tool_call: { name: 'tool_call', args: { op: 'call', name, operation, args } } },
    { stop: 'tool_calls' },
  ],
});
const SPEECH = { length: 90, lines: [[3, 6, 'The key lies under the blue pot.']] } as const;

async function lab(t: TestContext, turns: Turn[]) {
  const web = await startFixtureWeb(t);
  const ears = new Ears(SPEECH);
  const d = await wholeDaemon(t, turns, { web, fixtures: { 'media.hear': (p: Json) => ears.hear(p) } });
  assert.equal(await d.host.need('transcripts'), 'ready', d.lines.slice(-8).join(''));
  return { web, ears, d };
}

test('daemon.transcript: "sum up this episode" gets the words of a podcast without a yes, by its page', async (t) => {
  const url = 'https://example.org/e/7';
  const { web, ears, d } = await lab(t, [
    calls('skill', 'load', { name: 'sum-up' }),
    calls('transcript', 'link', { url }),
    says('She says where the key is [0:03].'),
  ]);
  web.set('example.org/e/7', {
    body: page('Episode 7', LONG).replace('</main>', '<audio src="/7.mp3"></audio></main>'),
  });
  web.set('example.org/7.mp3', { type: 'audio/mpeg', body: 'ID3 made up' });
  const wish = `Sum up this podcast episode for me: ${url}`;
  assert.equal(await d.ask(await d.thread(), wish), 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  const [offered = '', loaded = '', heard = ''] = d.script.seen.map(textOf);
  assert.ok(d.server.calls()[0]?.body.includes('sum-up: '), 'the index lists sum-up');
  assert.doesNotMatch(offered, /Perhaps meant/);
  const found = await d.host.port('skills').find('primary', 'personal', wish);
  assert.ok(found.some((f) => f.name === 'sum-up'));
  assert.ok(loaded.includes('builtin:sum-up'));
  assert.match(loaded, /Take the time from the line where it is said/);
  assert.match(heard, /\[0:03\] The key lies under the blue pot\./);
  assert.equal(ears.calls.length, 1);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), [], 'no yes is asked for');
});

test('daemon.transcript: a recording that the phone sends is named with the tool that reads it, and is written down', async (t) => {
  const { ears, d } = await lab(t, []);
  const thread = await d.thread();
  const bytes = new Uint8Array(Buffer.from('made up'));
  const kept = await d.phone.raw('POST', '/blobs', bytes, {
    headers: { 'content-type': 'application/octet-stream' },
  });
  const { sha256: blob } = kept.body as { sha256: string };
  d.script.add(calls('transcript', 'file', { file: blob }), says('The key is under the blue pot.'));
  const blocks: MessageBlock[] = [
    ...typed('What does it say?'),
    {
      ...{ type: 'attachment', blob, name: 'memo.m4a', mediaType: 'audio/mp4', size: bytes.length },
      inputKind: 'attached',
    },
  ];
  const { runId } = (await d.phone.change('POST', `/threads/${thread}/messages`, {
    blocks: blocks as unknown as Json,
  })) as { runId: string };
  const state = () => d.rows('SELECT state FROM runs WHERE id = ?', runId)[0]?.['state'];
  await until('the end', () => state() === 'succeeded');
  const [asked = '', heard = ''] = d.script.seen.map(textOf);
  assert.match(asked, /memo\.m4a[^\]]*not read; transcript writes down what is said in it/);
  assert.match(heard, /blue pot/);
  assert.equal(ears.calls.length, 1);
});

test('daemon.transcript: an automation sums up the newest episode of a feed at its times, with no yes at night', async (t) => {
  const url = 'https://example.org/pod.xml';
  const { web, ears, d } = await lab(t, []);
  web.set('example.org/pod.xml', {
    type: 'application/rss+xml',
    body: '<rss version="2.0"><channel><item><title>Episode 1</title><pubDate>Mon, 01 Jun 2026 07:00:00 GMT</pubDate><enclosure url="/1.mp3" type="audio/mpeg"/></item></channel></rss>',
  });
  web.set('example.org/1.mp3', { type: 'audio/mpeg', body: 'ID3 made up' });
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-8).join(''));
  const app = automationApp(d.phone);
  const { ref } = await app.put(
    automation({
      ...{ name: 'The podcast of the week', slug: 'podcast-of-the-week', trigger: every('0 8 1 1 *') },
      prompt: `Sum up the newest episode of ${url} in three points, each with its time.`,
      ...{ tools: ['transcript', 'web_fetch'], why: 'A summary needs a reader.' },
      delivery: { space: 'personal', notify: 'inbox' },
    }),
  );
  await app.enable(ref);
  const card: JsonObject = { op: 'text', markdown: 'She says where the key is [0:03].' };
  d.script.add(
    calls('transcript', 'link', { url }),
    { events: [{ tool_call: { name: 'send_card', args: card } }, { stop: 'tool_calls' }] },
    says('Done.'),
  );
  await app.run('podcast-of-the-week');
  const ended = () =>
    d.rows('SELECT state FROM occurrences WHERE ended_at IS NOT NULL').map((r) => ({ ...r }));
  await until('the automation has ended', () => ended().length === 1);
  d.script.check();
  assert.deepEqual(ended(), [{ state: 'done' }], d.lines.slice(-8).join(''));
  const heard = textOf(d.script.seen.at(-1) ?? assert.fail('the model was not asked'));
  assert.match(heard, /Episode 1/);
  assert.match(heard, /\[0:03\] The key lies under the blue pot\./);
  assert.equal(ears.calls.length, 1);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), [], 'no yes is asked for');
});
