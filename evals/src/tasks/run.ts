import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, MessageBlock } from '../../../proto/gen/ts/index.ts';
import { sha256Hex } from '../../../proto/src/signing.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { FakeSearch } from '../../../daemon/test/support/fake-search.ts';
import { startFixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import { putBot, putFact } from '../../../daemon/test/support/put-bot.ts';
import { typed } from '../../../daemon/test/support/temp-store.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import type { DrawnTask, Outcome, Trace } from './task.ts';

const parsed = (v: unknown): unknown => JSON.parse(String(v));

/** Plays one trace of a task on the daemon that ships, in a world of its own, and tells what became of it. */
export async function runTask(t: TestContext, task: DrawnTask, trace: Trace): Promise<Outcome> {
  const web = await startFixtureWeb(t);
  new FakeSearch(web).answers('tavily', task.finds);
  task.world(web);
  const turns = task.traces[trace === 'missing_tool' ? 'golden' : trace];
  const d = await wholeDaemon(t, turns, {
    ...{ web, secrets: { 'provider.tavily': 'a-key-of-tavily' } },
    ...(trace === 'missing_tool' ? { without: task.module ?? 'web' } : {}),
  });
  const entry = { kind: 'provider_entry', key: 'personal/tavily', value: { kind: 'search' }, at: Date.now() };
  d.store.tx((tx) => signed(tx, entry));
  const at = Date.now();
  if (task.bots !== undefined) assert.equal(await d.host.need('bots'), 'ready');
  d.store.tx((tx) => {
    for (const slug of task.bots ?? [])
      putBot(d.host, tx, { slug, spaces: ['personal'], soul: `I am the bot ${slug}.\n`, at });
    for (const [i, f] of (task.facts ?? []).entries())
      putFact(tx, { ...f, id: `fct_${String(i).padStart(26, '0')}`, since: at });
  });

  const threadId = await d.thread();
  const blocks: MessageBlock[] = [...typed(task.asks)];
  if (task.file !== undefined) {
    const { name, text } = task.file;
    const data = Buffer.from(text);
    const mediaType = 'text/plain';
    await d.phone.raw('POST', '/blobs', new Uint8Array(data), { headers: { 'content-type': mediaType } });
    const blob = sha256Hex(data);
    blocks.push({ type: 'attachment', blob, name, mediaType, size: data.length, inputKind: 'attached' });
  }
  const sent = await d.phone.change('POST', `/threads/${threadId}/messages`, {
    blocks: blocks as unknown as Json,
  });
  const state = await d.settled(sent['runId'] as string);

  const messages = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id");
  const pages = web.asked.filter((a) => !a.host.startsWith('api.'));
  const read = pages.filter((a) => web.answered(a) === 200).map((a) => `https://${a.host}${a.path}`);
  const [request] = d.script.seen;
  return {
    state,
    tools: request?.tools ?? [],
    said: messages
      .flatMap((m) => parsed(m['blocks']) as { type: string; text?: string }[])
      .map((b) => b.text ?? '')
      .join('\n'),
    waiting: d
      .rows(
        "SELECT kind, body FROM cards WHERE state = 'open' AND kind IN ('question', 'approval') ORDER BY id",
      )
      .map((c) => ({ kind: String(c['kind']), body: parsed(c['body']) as JsonObject })),
    effects: d.rows('SELECT id FROM actions').length,
    ...{ opened: pages.map((a) => `https://${a.host}${a.path}`), read },
    left: [...web.net.asked, ...web.asked.map((a) => `${a.host}${a.path} ${a.body}`)]
      .join('\n')
      .toLowerCase(),
    steps: d.rows("SELECT id FROM steps WHERE kind = 'tool'").length,
    costMicro: Number(d.rows('SELECT ifnull(sum(cost_micro), 0) AS n FROM usage')[0]?.['n']),
    notes: d.store.readTx((r) => {
      const home = d.host.port('homeRepo').view(r);
      return (home?.list('bots/primary/notes') ?? []).map((path) => home?.read(path) ?? '');
    }),
    peers: d.rows('SELECT bot FROM runs WHERE link IS NOT NULL ORDER BY id').map((r) => String(r['bot'])),
    prompts: d.script.seen.map(textOf).join('\n'),
  };
}
